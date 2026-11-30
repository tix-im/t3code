import { AuthStandardClientScopes, type AuthClientMetadata } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { ManagedLimits, ManagedPolicy, SessionStore } from "../../src/plugins/host.ts";
import { tiximPeerId } from "./endpointTransport.ts";

export const TiximPeerSessionKind = Schema.Literals(["bearer", "browser"]);
export type TiximPeerSessionKind = typeof TiximPeerSessionKind.Type;

export class TiximPeerSessionUnavailableError extends Schema.TaggedError<TiximPeerSessionUnavailableError>()(
  "TiximPeerSessionUnavailableError",
  {},
) {
  override get message(): string {
    return "Tixim peer sessions are only issued over tixim's endpoint socket.";
  }
}

export class TiximPeerSessionForbiddenError extends Schema.TaggedError<TiximPeerSessionForbiddenError>()(
  "TiximPeerSessionForbiddenError",
  { reason: Schema.Literals(["host", "origin", "fetch_site", "managed_policy"]) },
) {
  override get message(): string {
    return this.reason === "managed_policy"
      ? "The managed policy does not allow remote clients."
      : "Tixim peer sessions are only issued to the local tixim forwarder's own origin.";
  }
}

export class TiximPeerSessionIssueError extends Schema.TaggedError<TiximPeerSessionIssueError>()(
  "TiximPeerSessionIssueError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Failed to issue the tixim peer session.";
  }
}

export interface TiximPeerSessionRequest {
  /** The transport identity of the request's connection, if it crossed the endpoint socket. */
  readonly transportIdentity: string | undefined;
  readonly host: string | undefined;
  readonly origin: string | undefined;
  readonly fetchSite: string | undefined;
  readonly kind: TiximPeerSessionKind;
  readonly label: string | undefined;
  readonly client: AuthClientMetadata;
}

export interface IssuedTiximPeerSession {
  readonly peerId: string;
  readonly token: string;
  readonly expiresAt: DateTime.Utc;
  readonly cookieName: string;
}

export class TiximPeerSessions extends Context.Service<
  TiximPeerSessions,
  {
    /** Signs in the peer tixim proved for this connection, bound to that peer. */
    readonly issue: (
      request: TiximPeerSessionRequest,
    ) => Effect.Effect<
      IssuedTiximPeerSession,
      TiximPeerSessionUnavailableError | TiximPeerSessionForbiddenError | TiximPeerSessionIssueError
    >;
  }
>()("t3/plugins/tixim/TiximPeerSessions") {}

// The local forwarder is reached as a loopback origin on whatever port it picked.
const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;

/** Why a request must not get a peer session, or undefined when it may. */
const refusal = (request: TiximPeerSessionRequest) => {
  const host = request.host?.trim().toLowerCase();
  if (host === undefined || !LOOPBACK_HOST.test(host)) return "host" as const;
  if (request.origin !== undefined && request.origin.toLowerCase() !== `http://${host}`) {
    return "origin" as const;
  }
  if (
    request.fetchSite !== undefined &&
    request.fetchSite !== "same-origin" &&
    request.fetchSite !== "none"
  ) {
    return "fetch_site" as const;
  }
  return undefined;
};

const peerLabel = (peerId: string) => `tixim device ${peerId.slice(0, 12)}…${peerId.slice(-4)}`;

const make = Effect.gen(function* () {
  const sessions = yield* SessionStore.SessionStore;
  const policy = yield* ManagedPolicy.ManagedPolicy;

  const issue: TiximPeerSessions["Service"]["issue"] = Effect.fn("TiximPeerSessions.issue")(
    function* (request) {
      const peerId = tiximPeerId(request.transportIdentity);
      if (peerId === undefined || request.transportIdentity === undefined) {
        return yield* new TiximPeerSessionUnavailableError({});
      }
      const reason = ManagedLimits.allowsRemoteClients(policy)
        ? refusal(request)
        : "managed_policy";
      if (reason !== undefined) return yield* new TiximPeerSessionForbiddenError({ reason });
      const label = request.label?.trim()
        ? `${request.label.trim()} · ${peerLabel(peerId)}`
        : peerLabel(peerId);
      const session = yield* sessions
        .issue({
          method: request.kind === "bearer" ? "bearer-access-token" : "browser-session-cookie",
          scopes: AuthStandardClientScopes,
          transportBinding: request.transportIdentity,
          client: { ...request.client, label },
        })
        .pipe(Effect.mapError((cause) => new TiximPeerSessionIssueError({ cause })));
      return {
        peerId,
        token: session.token,
        expiresAt: DateTime.toUtc(session.expiresAt),
        cookieName: sessions.cookieName,
      };
    },
  );

  return TiximPeerSessions.of({ issue });
});

export const layer = Layer.effect(TiximPeerSessions, make);
