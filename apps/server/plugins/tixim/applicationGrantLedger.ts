import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { BootstrapClaims } from "./applicationAssertion.ts";

export class ApplicationGrantDenied extends Schema.TaggedError<
  ApplicationGrantDenied,
  { readonly brand: unique symbol }
>()("ApplicationGrantDenied", {}) {}

function callerKey(claims: BootstrapClaims): string {
  return JSON.stringify([
    claims.caller.uid,
    claims.caller.package,
    claims.caller.signingCertificates,
  ]);
}

/** Atomically consume the nonce and verify the immutable grant binding. */
export const consumeBootstrap = Effect.fn("TiximApplicationGrants.consumeBootstrap")(function* (
  claims: BootstrapClaims,
) {
  if (claims.operation !== "bootstrap") return yield* new ApplicationGrantDenied();
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM tixim_application_nonces WHERE expires_at <= ${claims.issuedAt}`;
  yield* sql`INSERT INTO tixim_application_nonces (nonce, expires_at) VALUES (${claims.nonce}, ${claims.expiresAt})`.pipe(
    Effect.mapError(() => new ApplicationGrantDenied()),
  );
  const caller = callerKey(claims);
  yield* sql`INSERT INTO tixim_application_grants (grant_id, caller, access)
    VALUES (${claims.grant}, ${caller}, ${claims.access}) ON CONFLICT(grant_id) DO NOTHING`;
  const rows = yield* sql<{ caller: string; access: string; revoked: number }>`
    SELECT caller, access, revoked FROM tixim_application_grants WHERE grant_id = ${claims.grant}`;
  const row = rows[0];
  if (!row || row.revoked !== 0 || row.caller !== caller || row.access !== claims.access) {
    return yield* new ApplicationGrantDenied();
  }
});

/** Refuse a session created concurrently with grant revocation. */
export const recordSession = Effect.fn("TiximApplicationGrants.recordSession")(function* (
  grantId: string,
  sessionId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    sessionId: string;
  }>`INSERT INTO tixim_application_sessions (session_id, grant_id)
    SELECT ${sessionId}, grant_id FROM tixim_application_grants WHERE grant_id = ${grantId} AND revoked = 0
    RETURNING session_id AS sessionId`;
  if (rows.length !== 1) return yield* new ApplicationGrantDenied();
});

/** Revocation tombstones prevent delayed bootstrap assertions from resurrecting a grant. */
export const revokeGrant = Effect.fn("TiximApplicationGrants.revokeGrant")(function* (
  claims: BootstrapClaims,
) {
  if (claims.operation !== "revoke") return yield* new ApplicationGrantDenied();
  const sql = yield* SqlClient.SqlClient;
  const caller = callerKey(claims);
  yield* sql`INSERT INTO tixim_application_grants (grant_id, caller, access, revoked)
    VALUES (${claims.grant}, ${caller}, ${claims.access}, 1) ON CONFLICT(grant_id) DO NOTHING`;
  const rows = yield* sql<{ caller: string; access: string }>`
    SELECT caller, access FROM tixim_application_grants WHERE grant_id = ${claims.grant}`;
  if (rows[0]?.caller !== caller || rows[0]?.access !== claims.access)
    return yield* new ApplicationGrantDenied();
  yield* sql`UPDATE tixim_application_grants SET revoked = 1 WHERE grant_id = ${claims.grant}`;
  return yield* sql<{
    sessionId: string;
  }>`SELECT session_id AS sessionId FROM tixim_application_sessions WHERE grant_id = ${claims.grant}`;
});
