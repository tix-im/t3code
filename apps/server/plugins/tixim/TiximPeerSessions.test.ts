import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthStandardClientScopes } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SessionStore from "../../src/auth/SessionStore.ts";
import * as ServerSecretStore from "../../src/auth/ServerSecretStore.ts";
import * as ServerConfig from "../../src/config.ts";
import * as ServerEnvironment from "../../src/environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../../src/persistence/Sqlite.ts";
import * as ManagedPolicy from "../../src/policy/ManagedPolicy.ts";
import { tiximPeerIdentity } from "./endpointTransport.ts";
import * as TiximPeerSessions from "./TiximPeerSessions.ts";

const PEER = "7f3a2be190c4".padEnd(60, "0") + "c91e";
const IDENTITY = tiximPeerIdentity(PEER);

const layerPeerSessions = (policy?: Parameters<typeof ManagedPolicy.layerTest>[0]) =>
  TiximPeerSessions.layer.pipe(
    Layer.provideMerge(SessionStore.layer),
    Layer.provide(ManagedPolicy.layerTest(policy)),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-tixim-peer-test-" })),
  );

const request = (
  overrides: Partial<TiximPeerSessions.TiximPeerSessionRequest> = {},
): TiximPeerSessions.TiximPeerSessionRequest => ({
  transportIdentity: IDENTITY,
  host: "127.0.0.1:41234",
  origin: undefined,
  fetchSite: undefined,
  kind: "bearer",
  label: undefined,
  client: { deviceType: "unknown" },
  ...overrides,
});

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))(
  "TiximPeerSessions",
  (it) => {
    it.effect("issues standard sessions bound to the peer tixim proved", () =>
      Effect.gen(function* () {
        const peerSessions = yield* TiximPeerSessions.TiximPeerSessions;
        const sessions = yield* SessionStore.SessionStore;

        const bearer = yield* peerSessions.issue(request({ label: "CLI" }));
        expect(bearer.peerId).toBe(PEER);
        const verified = yield* sessions.verify(bearer.token);
        expect(verified).toMatchObject({
          method: "bearer-access-token",
          subject: `transport:${IDENTITY}`,
          scopes: AuthStandardClientScopes,
          transportBinding: IDENTITY,
          client: { label: "CLI · tixim device 7f3a2be190c4…c91e" },
        });

        const browser = yield* peerSessions.issue(
          request({
            kind: "browser",
            host: "localhost:41234",
            origin: "http://localhost:41234",
            fetchSite: "same-origin",
          }),
        );
        expect(browser.cookieName).toBe(sessions.cookieName);
        expect(yield* sessions.verify(browser.token)).toMatchObject({
          method: "browser-session-cookie",
          transportBinding: IDENTITY,
          client: { label: "tixim device 7f3a2be190c4…c91e" },
        });
        yield* peerSessions.issue(request({ host: "[::1]:9", fetchSite: "none" }));
      }).pipe(Effect.provide(layerPeerSessions())),
    );

    it.effect("refuses requests that did not cross tixim's endpoint socket", () =>
      Effect.gen(function* () {
        const peerSessions = yield* TiximPeerSessions.TiximPeerSessions;
        for (const transportIdentity of [undefined, "other-transport:abc"]) {
          const refused = yield* Effect.flip(peerSessions.issue(request({ transportIdentity })));
          expect(refused._tag).toBe("TiximPeerSessionUnavailableError");
        }
      }).pipe(Effect.provide(layerPeerSessions())),
    );

    it.effect.each([
      ["host", { host: "box.tail1234.ts.net" }],
      ["host", { host: "127.0.0.1.evil.example:80" }],
      ["host", { host: undefined }],
      ["origin", { origin: "http://127.0.0.1:9999" }],
      ["origin", { origin: "null" }],
      ["fetch_site", { fetchSite: "cross-site" }],
      ["fetch_site", { fetchSite: "same-site" }],
    ] as const)("refuses a request with a foreign %s", ([reason, overrides]) =>
      Effect.gen(function* () {
        const peerSessions = yield* TiximPeerSessions.TiximPeerSessions;
        const refused = yield* Effect.flip(peerSessions.issue(request(overrides)));
        expect(refused).toMatchObject({ _tag: "TiximPeerSessionForbiddenError", reason });
      }).pipe(Effect.provide(layerPeerSessions())),
    );

    it.effect("refuses peers when the managed policy keeps clients on this machine", () =>
      Effect.gen(function* () {
        const peerSessions = yield* TiximPeerSessions.TiximPeerSessions;
        const refused = yield* Effect.flip(peerSessions.issue(request()));
        expect(refused).toMatchObject({ reason: "managed_policy" });
      }).pipe(
        Effect.provide(
          layerPeerSessions({
            schemaVersion: 1,
            organization: "Example Corp",
            limits: { clients: ["desktop", "local-browser"] },
          }),
        ),
      ),
    );
  },
);
