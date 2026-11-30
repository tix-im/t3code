// The fixture sends tixim's PROXY v2 header over a real unix socket into the real router.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";

import * as SessionStore from "../../src/auth/SessionStore.ts";
import * as ServerSecretStore from "../../src/auth/ServerSecretStore.ts";
import * as ServerConfig from "../../src/config.ts";
import * as EndpointSocket from "../../src/endpointSocket.ts";
import * as ServerEnvironment from "../../src/environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../../src/persistence/Sqlite.ts";
import * as ManagedPolicy from "../../src/policy/ManagedPolicy.ts";
import { endpointTransport, tiximPeerIdentity } from "./endpointTransport.ts";
import * as TiximHttp from "./http.ts";
import * as TiximPeerSessions from "./TiximPeerSessions.ts";

const PEER = Buffer.alloc(32, 0xab);
const PEER_HEX = PEER.toString("hex");

const proxyHeader = Buffer.concat([
  Buffer.of(0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a),
  Buffer.of(0x21, 0x00, 0x00, 35, 0xe0, 0x00, 32),
  PEER,
]);

const post = (body: string, headers: Readonly<Record<string, string>> = {}) =>
  [
    `POST ${TiximHttp.TIXIM_PEER_SESSION_ROUTE} HTTP/1.1`,
    ...Object.entries({
      host: "127.0.0.1:41234",
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body)),
      connection: "close",
      ...headers,
    }).map(([name, value]) => `${name}: ${value}`),
    "",
    body,
  ].join("\r\n");

/** Writes the bytes, half-closes, and parses the reply. */
const exchange = (socket: NodeNet.Socket, bytes: Buffer) =>
  Effect.callback<{ status: number; headers: string; body: string }>((resume) => {
    let received = "";
    socket.on("data", (data) => (received += data.toString()));
    socket.on("error", () => {});
    socket.on("close", () => {
      const [head = "", body = ""] = received.split("\r\n\r\n");
      resume(Effect.succeed({ status: Number(head.split(" ")[1]), headers: head, body }));
    });
    socket.on("connect", () => socket.end(bytes));
  });

const layerPeerSessions = TiximPeerSessions.layer.pipe(
  Layer.provideMerge(SessionStore.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-tixim-http-test-" })),
);

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-tixim-http-" });
  const path = NodePath.join(dir, "t3.sock");
  const server = NodeHttp.createServer();
  yield* Layer.build(
    HttpRouter.serve(TiximHttp.layer).pipe(
      Layer.provide(NodeHttpServer.layer(() => server, { port: 0, host: "127.0.0.1" })),
    ),
  );
  yield* EndpointSocket.serveEndpointSocket(server, { path, transport: endpointTransport });
  const { port } = server.address() as NodeNet.AddressInfo;
  return {
    viaSocket: (request: string) =>
      exchange(NodeNet.createConnection(path), Buffer.concat([proxyHeader, Buffer.from(request)])),
    viaTcp: (request: string) =>
      exchange(NodeNet.createConnection(port, "127.0.0.1"), Buffer.from(request)),
  };
});

it.live("signs in the peer whose PROXY header opened the socket, and nobody else", () =>
  Effect.gen(function* () {
    const { viaSocket, viaTcp } = yield* fixture;
    const sessions = yield* SessionStore.SessionStore;

    const bearer = yield* viaSocket(post(`{"kind":"bearer","label":"CLI"}`));
    expect(bearer.status).toBe(200);
    const issued = JSON.parse(bearer.body);
    expect(issued).toMatchObject({ peerId: PEER_HEX, expiresAt: expect.any(String) });
    expect(yield* sessions.verify(issued.sessionToken)).toMatchObject({
      transportBinding: tiximPeerIdentity(PEER_HEX),
    });

    const browser = yield* viaSocket(
      post(`{"kind":"browser"}`, {
        origin: "http://127.0.0.1:41234",
        "sec-fetch-site": "same-origin",
      }),
    );
    expect(browser.status).toBe(200);
    expect(Object.keys(JSON.parse(browser.body)).toSorted()).toEqual(["expiresAt", "peerId"]);
    expect(browser.headers).toMatch(
      new RegExp(`set-cookie: ${sessions.cookieName}=.+HttpOnly`, "i"),
    );

    expect((yield* viaSocket(post(`{"kind":"admin"}`))).status).toBe(400);
    expect((yield* viaSocket(post(`{"kind":"bearer"}`, { host: "t3.example.com" }))).status).toBe(
      403,
    );
    expect(
      (yield* viaSocket(post(`{"kind":"browser"}`, { origin: "https://evil.example" }))).status,
    ).toBe(403);
    expect((yield* viaTcp(post(`{"kind":"bearer"}`))).status).toBe(404);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      layerPeerSessions.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
      ),
    ),
  ),
);
