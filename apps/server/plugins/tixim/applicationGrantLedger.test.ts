import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import Migration from "./migrations/007_TiximApplicationGrants.ts";
import { consumeBootstrap, recordSession, revokeGrant } from "./applicationGrantLedger.ts";
import type { BootstrapClaims } from "./applicationAssertion.ts";

function claims(): BootstrapClaims {
  return {
    version: 1,
    operation: "bootstrap",
    application: "t3-code",
    endpoint: {
      daemon: "daemon",
      owner: { kind: "workflow", run: "wf-one", view: "server" },
      endpoint: "http",
    },
    grant: "grant",
    caller: { uid: 10001, package: "org.example.app", signingCertificates: ["a".repeat(64)] },
    access: "read-only",
    nonce: "nonce",
    issuedAt: 100,
    expiresAt: 160,
  };
}

it.effect("consumes a nonce once and rolls back when session creation fails", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Migration;
    const c = claims();
    const failed = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* consumeBootstrap(c);
          return yield* Effect.fail("session creation failed");
        }),
      )
      .pipe(Effect.result);
    expect(failed._tag).toBe("Failure");
    yield* sql.withTransaction(consumeBootstrap(c));
    const replay = yield* sql.withTransaction(consumeBootstrap(c)).pipe(Effect.result);
    expect(replay._tag).toBe("Failure");
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("rejects changed callers and access levels and retains a revocation tombstone", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Migration;
    const c = claims();
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* consumeBootstrap(c);
        yield* recordSession(c.grant, "session");
      }),
    );
    for (const next of [
      { ...c, nonce: "changed-caller", caller: { ...c.caller, uid: 10002 } },
      { ...c, nonce: "changed-access", access: "full-access" as const },
    ]) {
      const result = yield* sql.withTransaction(consumeBootstrap(next)).pipe(Effect.result);
      expect(result._tag).toBe("Failure");
    }
    const revoked = yield* sql.withTransaction(revokeGrant({ ...c, operation: "revoke" }));
    expect(revoked).toEqual([{ sessionId: "session" }]);
    expect(yield* sql.withTransaction(revokeGrant({ ...c, operation: "revoke" }))).toEqual(revoked);
    const reconnect = yield* sql
      .withTransaction(consumeBootstrap({ ...c, nonce: "reconnect" }))
      .pipe(Effect.result);
    expect(reconnect._tag).toBe("Failure");
    yield* sql.withTransaction(
      revokeGrant({ ...c, grant: "not-yet-redeemed", operation: "revoke" }),
    );
    const delayed = yield* sql
      .withTransaction(consumeBootstrap({ ...c, grant: "not-yet-redeemed", nonce: "delayed" }))
      .pipe(Effect.result);
    expect(delayed._tag).toBe("Failure");
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
