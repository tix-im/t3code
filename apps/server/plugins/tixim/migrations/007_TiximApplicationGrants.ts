import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE tixim_application_grants (
    grant_id TEXT PRIMARY KEY,
    caller TEXT NOT NULL,
    access TEXT NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0
  )`;
  yield* sql`CREATE TABLE tixim_application_nonces (
    nonce TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
  )`;
  yield* sql`CREATE TABLE tixim_application_sessions (
    session_id TEXT PRIMARY KEY,
    grant_id TEXT NOT NULL REFERENCES tixim_application_grants(grant_id)
  )`;
  yield* sql`CREATE INDEX tixim_application_sessions_grant ON tixim_application_sessions(grant_id)`;
});
