import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as DateTime from "effect/DateTime";
import * as Signature from "effect/crypto/Signature";
import * as TestClock from "effect/testing/TestClock";
import { AuthSessionId, EnvironmentId, mcpClientScopes } from "@t3tools/contracts";
import { ManagedPolicy, ServerEnvironment, SessionStore } from "../../src/plugins/host.ts";
import * as ApplicationBootstrap from "./ApplicationBootstrap.ts";
import Migration from "./migrations/007_TiximApplicationGrants.ts";
import fixture from "./applicationAssertion.fixture.json" with { type: "json" };

it.effect("refuses unconfigured bootstrap without issuing a session", () =>
  Effect.gen(function* () {
    yield* Migration;
    return yield* Effect.gen(function* () {
      const service = yield* ApplicationBootstrap.ApplicationBootstrap;
      const result = yield* service.redeem("untrusted").pipe(Effect.result);
      expect(result._tag).toBe("Failure");
    }).pipe(Effect.provide(ApplicationBootstrap.layer));
  }).pipe(
    Effect.provideService(HostProcess.Environment, {}),
    Effect.provide(
      Layer.mergeAll(
        NodeSqliteClient.layer({ filename: ":memory:" }),
        NodeCrypto.layer,
        ManagedPolicy.layerTest(),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("test")),
        }),
        Layer.mock(SessionStore.SessionStore)({
          cookieName: "test",
          legacyCookieName: undefined,
          issue: () => Effect.die("Unconfigured bootstrap must not create a session"),
          listActive: () => Effect.succeed([]),
        }),
      ),
    ),
  ),
);

it.effect("redeems once through SessionStore with the approved scopes and runtime ceiling", () =>
  Effect.gen(function* () {
    let issued = 0;
    const revoked: string[] = [];
    yield* TestClock.setTime(100_000);
    yield* Migration;
    yield* Effect.gen(function* () {
      const service = yield* ApplicationBootstrap.ApplicationBootstrap;
      const session = yield* service.redeem(fixture.assertion);
      expect(session.token).toBe("t3-session-token");
      expect(session.environmentId).toBe("test");
      expect(issued).toBe(1);
      expect((yield* service.redeem(fixture.assertion).pipe(Effect.result))._tag).toBe("Failure");
      expect(issued).toBe(1);
      const signature = yield* Signature.Signature;
      const key = yield* Signature.privateKey(Signature.ed25519, new Uint8Array(32).fill(7));
      const signed = Effect.fn("ApplicationBootstrapTest.sign")(function* (
        operation: string,
        nonce: string,
      ) {
        const payload = Buffer.from(JSON.stringify({ ...fixture.claims, operation, nonce }));
        const bytes = yield* signature.sign(
          key,
          Buffer.concat([Buffer.from("tixim/application-bootstrap/v1\0"), payload]),
        );
        return `${payload.toString("base64url")}.${Buffer.from(bytes).toString("base64url")}`;
      });
      yield* service.revoke(yield* signed("revoke", "revocation"));
      expect(revoked).toEqual(["issued-session"]);
      expect(
        (yield* service.redeem(yield* signed("bootstrap", "reconnect")).pipe(Effect.result))._tag,
      ).toBe("Failure");
      expect(issued).toBe(1);
    }).pipe(
      Effect.provide(
        ApplicationBootstrap.layer.pipe(
          Layer.provide(
            Layer.mock(SessionStore.SessionStore)({
              cookieName: "test",
              legacyCookieName: undefined,
              listActive: () =>
                Effect.succeed(
                  issued === 0
                    ? []
                    : [
                        {
                          sessionId: AuthSessionId.make("issued-session"),
                          subject: "tixim-broker:grant",
                          method: "bearer-access-token" as const,
                          client: { deviceType: "mobile" as const },
                          issuedAt: DateTime.makeUnsafe(100_000),
                          expiresAt: DateTime.makeUnsafe(200_000),
                          lastConnectedAt: null,
                          connected: true,
                          current: false,
                          scopes: [],
                        },
                      ],
                ),
              issue: (input) =>
                Effect.sync(() => {
                  expect(input?.subject).toBe("tixim-broker:grant");
                  expect(input?.scopes).toEqual(mcpClientScopes("approval-required"));
                  expect(input?.runtimeModeCeiling).toBe("approval-required");
                  expect(input?.client?.label).toBe(fixture.claims.caller.package);
                  issued++;
                  return {
                    sessionId: AuthSessionId.make("issued-session"),
                    token: "t3-session-token",
                    method: "bearer-access-token" as const,
                    client: { deviceType: "mobile" as const },
                    expiresAt: DateTime.makeUnsafe(200_000),
                    scopes: mcpClientScopes("approval-required"),
                  };
                }),
              revoke: (id) =>
                Effect.sync(() => {
                  revoked.push(id);
                  return true;
                }),
            }),
          ),
        ),
      ),
    );
  }).pipe(
    Effect.provideService(HostProcess.Environment, {
      T3CODE_APPLICATION_TRUST: JSON.stringify({
        issuerPublicKey: fixture.issuerPublicKey,
        endpoint: fixture.claims.endpoint,
      }),
    }),
    Effect.provide(
      Layer.mergeAll(
        NodeSqliteClient.layer({ filename: ":memory:" }),
        NodeCrypto.layer,
        ManagedPolicy.layerTest(),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("test")),
        }),
      ),
    ),
  ),
);
