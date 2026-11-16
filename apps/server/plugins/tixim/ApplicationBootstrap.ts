import { AuthSessionId, AuthStandardClientScopes, mcpClientScopes } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Signature from "effect/crypto/Signature";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import {
  ManagedLimits,
  ManagedPolicy,
  ServerEnvironment,
  SessionStore,
} from "../../src/plugins/host.ts";
import { ApplicationEndpoint, verifyBootstrap } from "./applicationAssertion.ts";
import { consumeBootstrap, recordSession, revokeGrant } from "./applicationGrantLedger.ts";

export class BootstrapDenied extends Schema.TaggedError<
  BootstrapDenied,
  { readonly brand: unique symbol }
>()("BootstrapDenied", {}) {}
export class ApplicationBootstrap extends Context.Service<
  ApplicationBootstrap,
  {
    readonly redeem: (
      assertion: string,
    ) => Effect.Effect<
      { readonly token: string; readonly environmentId: string; readonly expiresAt: string },
      BootstrapDenied
    >;
    readonly revoke: (assertion: string) => Effect.Effect<void, BootstrapDenied>;
  }
>()("t3/plugins/tixim/ApplicationBootstrap") {}

const decodeTrust = Schema.decodeUnknownOption(
  Schema.Struct({ issuerPublicKey: Schema.String, endpoint: ApplicationEndpoint }),
);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const signature = yield* Signature.Signature;
  const sessions = yield* SessionStore.SessionStore;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const variables = yield* HostProcess.Environment;
  const trust = decodeTrust(
    (() => {
      try {
        return JSON.parse(variables.T3CODE_APPLICATION_TRUST ?? "null") as unknown;
      } catch {
        return null;
      }
    })(),
    { onExcessProperty: "error" },
  );
  const verify = Effect.fn("ApplicationBootstrap.verify")(function* (
    assertion: string,
    operation: "bootstrap" | "revoke",
  ) {
    if (
      trust._tag === "None" ||
      (operation === "bootstrap" && !ManagedLimits.allowsRemoteClients(policy))
    )
      return yield* new BootstrapDenied();
    const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    return yield* verifyBootstrap(assertion, trust.value, now, operation).pipe(
      Effect.provideService(Signature.Signature, signature),
      Effect.mapError(() => new BootstrapDenied()),
    );
  });
  const redeem = Effect.fn("ApplicationBootstrap.redeem")(
    function* (assertion: string) {
      const claims = yield* verify(assertion, "bootstrap");
      yield* sql.withTransaction(consumeBootstrap(claims));
      const issued = yield* sessions.issue({
        subject: `tixim-broker:${claims.grant}`,
        method: "bearer-access-token",
        scopes:
          claims.access === "full-access"
            ? AuthStandardClientScopes
            : mcpClientScopes(claims.access),
        runtimeModeCeiling: claims.access === "read-only" ? "approval-required" : claims.access,
        client: { deviceType: "mobile", label: claims.caller.package, os: "Android" },
      });
      yield* sql
        .withTransaction(recordSession(claims.grant, issued.sessionId))
        .pipe(Effect.onError(() => sessions.revoke(issued.sessionId).pipe(Effect.orDie)));
      return {
        token: issued.token,
        environmentId: yield* environment.getEnvironmentId,
        expiresAt: DateTime.formatIso(issued.expiresAt),
      };
    },
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.mapError(() => new BootstrapDenied()),
  );
  const revoke = Effect.fn("ApplicationBootstrap.revoke")(
    function* (assertion: string) {
      const claims = yield* verify(assertion, "revoke");
      yield* sql.withTransaction(revokeGrant(claims));
      const active = yield* sessions.listActive();
      yield* Effect.forEach(
        active.filter((session) => session.subject === `tixim-broker:${claims.grant}`),
        (session) => sessions.revoke(AuthSessionId.make(session.sessionId)),
        { discard: true },
      );
    },
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.mapError(() => new BootstrapDenied()),
  );
  const pending = yield* sql<{
    grantId: string;
  }>`SELECT grant_id AS grantId FROM tixim_application_grants WHERE revoked = 1`;
  if (pending.length > 0) {
    const subjects = new Set(pending.map((grant) => `tixim-broker:${grant.grantId}`));
    const active = yield* sessions.listActive();
    yield* Effect.forEach(
      active.filter((session) => subjects.has(session.subject)),
      (session) => sessions.revoke(session.sessionId),
      { discard: true },
    );
  }
  return ApplicationBootstrap.of({ redeem, revoke });
});
export const layer = Layer.effect(ApplicationBootstrap, make);
