// The fixture drives real unix and TCP sockets against a raw Node HTTP server.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import * as EndpointSocket from "./endpointSocket.ts";
import { closeNonPrivateNetworkConnections } from "./startupAccess.ts";

const PREFIX = "HELLO ";

// A stand-in preamble: `HELLO <identity>\n`.
const transport: EndpointSocket.EndpointTransport = {
  defaultSocketPath: undefined,
  bootstrapMethods: ["one-time-token"],
  parsePreamble: (bytes) => {
    const text = Buffer.from(bytes).toString("latin1");
    if (!text.startsWith(PREFIX)) {
      return PREFIX.startsWith(text) ? { _tag: "Incomplete" } : { _tag: "Invalid" };
    }
    const end = text.indexOf("\n");
    return end === -1
      ? { _tag: "Incomplete" }
      : { _tag: "Complete", length: end + 1, identity: text.slice(PREFIX.length, end) };
  },
};

const GET = "GET / HTTP/1.1\r\nHost: 127.0.0.1:4000\r\nConnection: close\r\n\r\n";

/** Writes the chunks one flush after another, half-closes, and resolves with the reply. */
const exchange = (connect: () => NodeNet.Socket, chunks: ReadonlyArray<string>) =>
  Effect.callback<string>((resume) => {
    const socket = connect();
    let received = "";
    socket.on("data", (data) => (received += data.toString()));
    socket.on("error", () => {});
    socket.on("close", () => resume(Effect.succeed(received)));
    const writeFrom = (index: number) => {
      const chunk = chunks[index];
      if (chunk === undefined) return socket.end();
      socket.write(chunk, () => writeFrom(index + 1));
    };
    socket.on("connect", () => writeFrom(0));
  });

const statusAndBody = (response: string) => ({
  status: response.split(" ")[1],
  body: response.split("\r\n\r\n")[1],
});

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-endpoint-socket-" });
  const path = NodePath.join(dir, "t3.sock");
  // A socket file left behind by a crashed server.
  const stale = NodeNet.createServer();
  yield* Effect.callback<void>((resume) => {
    stale.listen(path, () => resume(Effect.void));
  });
  NodeFS.renameSync(path, `${path}.moved`);
  stale.close();
  NodeFS.renameSync(`${path}.moved`, path);

  const server = NodeHttp.createServer((request, response) => {
    const identity = EndpointSocket.transportIdentity({ source: request } as never);
    response.end(identity?.id ?? "none");
  });
  // Endpoint connections have no IP addresses and must survive the private-network guard.
  yield* closeNonPrivateNetworkConnections(server, EndpointSocket.isEndpointConnection);
  yield* Effect.acquireRelease(
    Effect.callback<void>((resume) => {
      server.listen(0, "127.0.0.1", () => resume(Effect.void));
    }),
    () => Effect.sync(() => server.close()),
  );
  yield* EndpointSocket.serveEndpointSocket(server, { path, transport });
  const address = server.address() as NodeNet.AddressInfo;
  return {
    path,
    viaSocket: (chunks: ReadonlyArray<string>) =>
      exchange(() => NodeNet.createConnection(path), chunks),
    viaTcp: (chunks: ReadonlyArray<string>) =>
      exchange(() => NodeNet.createConnection(address.port, "127.0.0.1"), chunks),
  };
});

it.live("serves endpoint socket requests with the identity their preamble proves", () =>
  Effect.gen(function* () {
    const { path, viaSocket, viaTcp } = yield* fixture;
    expect(NodeFS.statSync(path).mode & 0o777).toBe(0o660);

    expect(statusAndBody(yield* viaSocket([`${PREFIX}peer-a\n${GET}`]))).toEqual({
      status: "200",
      body: "peer-a",
    });
    expect(statusAndBody(yield* viaSocket(["HEL", `LO peer-b\n`, GET]))).toEqual({
      status: "200",
      body: "peer-b",
    });
    const concurrent = yield* Effect.forEach(
      ["peer-c", "peer-d"],
      (peer) => viaSocket([`${PREFIX}${peer}\n${GET}`]),
      { concurrency: "unbounded" },
    );
    expect(concurrent.map((response) => statusAndBody(response).body)).toEqual([
      "peer-c",
      "peer-d",
    ]);
    // Requests that never crossed the endpoint socket carry no identity, whatever they send.
    expect(statusAndBody(yield* viaTcp([`${GET}`])).body).toBe("none");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("drops endpoint socket connections without a valid preamble", () =>
  Effect.gen(function* () {
    const { viaSocket } = yield* fixture;
    expect(yield* viaSocket([GET])).toBe("");
    expect(yield* viaSocket([`${PREFIX}peer-a`])).toBe("");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
