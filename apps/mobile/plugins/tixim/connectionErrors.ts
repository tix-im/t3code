import {
  ConnectionBlockedError,
  ConnectionTransientError,
} from "@t3tools/client-runtime/connection";
import * as Schema from "effect/Schema";

const isBlocked = Schema.is(ConnectionBlockedError);
export function mapError(cause: unknown) {
  if (isBlocked(cause)) return cause;
  const code = typeof cause === "object" && cause !== null && "code" in cause ? cause.code : null;
  const action =
    code === "brokerMissing"
      ? "Install Tix and pair it with your daemon, then reconnect."
      : code === "incompatibleBroker"
        ? "Update Tix to a compatible version, then reconnect."
        : code === "consentCancelled" || code === "selectionExpired"
          ? "Tix authorization did not complete. Choose Connect through Tix to try again."
          : null;
  if (action !== null)
    return new ConnectionBlockedError({ reason: "configuration", detail: action });
  const detail = cause instanceof Error ? cause.message : String(cause);
  if (/revoked|permission|denied|Install|incompatible|missing/i.test(detail))
    return new ConnectionBlockedError({ reason: "configuration", detail });
  return new ConnectionTransientError({ reason: "transport", detail });
}
