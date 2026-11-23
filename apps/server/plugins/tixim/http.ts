import * as ByteSize from "effect/ByteSize";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { deriveAuthClientMetadata, transportIdentity } from "../../src/plugins/host.ts";
import { tiximPeerId } from "./endpointTransport.ts";
import * as TiximPeerSessions from "./TiximPeerSessions.ts";

export const TIXIM_PEER_SESSION_ROUTE = "/api/auth/tixim-peer/session";

const TiximPeerSessionBody = Schema.Struct({
  kind: TiximPeerSessions.TiximPeerSessionKind,
  label: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(120))),
});
const decodeBody = Schema.decodeUnknownEffect(TiximPeerSessionBody);

const NO_STORE = { "cache-control": "no-store", pragma: "no-cache" };
const errorResponse = (status: number, error: string) =>
  HttpServerResponse.json({ error }, { status, headers: NO_STORE });

/** Signs in the tixim peer this request came from; absent over every other transport. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const peerSessions = yield* TiximPeerSessions.TiximPeerSessions;
    const router = yield* HttpRouter.HttpRouter;
    yield* router.add("POST", TIXIM_PEER_SESSION_ROUTE, handle(peerSessions));
  }),
);

const handle = Effect.fn("TiximHttp.handlePeerSession")(function* (
  peerSessions: TiximPeerSessions.TiximPeerSessions["Service"],
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const identity = transportIdentity(request)?.id;
  if (tiximPeerId(identity) === undefined) return yield* errorResponse(404, "not_found");
  const body = yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(4096)),
    Effect.flatMap(decodeBody),
    Effect.option,
  );
  if (body._tag === "None") return yield* errorResponse(400, "invalid_request");
  const { kind, label } = body.value;
  return yield* peerSessions
    .issue({
      transportIdentity: identity,
      host: request.headers.host,
      origin: request.headers.origin,
      fetchSite: request.headers["sec-fetch-site"],
      kind,
      label,
      client: deriveAuthClientMetadata({ request }),
    })
    .pipe(
      Effect.flatMap((issued) => {
        const expiresAt = DateTime.formatIso(issued.expiresAt);
        return kind === "bearer"
          ? HttpServerResponse.json(
              { peerId: issued.peerId, sessionToken: issued.token, expiresAt },
              { headers: NO_STORE },
            )
          : HttpServerResponse.json(
              { peerId: issued.peerId, expiresAt },
              { headers: NO_STORE },
            ).pipe(
              Effect.flatMap(
                HttpServerResponse.setCookie(issued.cookieName, issued.token, {
                  expires: DateTime.toDate(issued.expiresAt),
                  httpOnly: true,
                  path: "/",
                  sameSite: "lax",
                }),
              ),
            );
      }),
      Effect.catchTags({
        TiximPeerSessionUnavailableError: () => errorResponse(404, "not_found"),
        TiximPeerSessionForbiddenError: (error) => errorResponse(403, error.reason),
        TiximPeerSessionIssueError: (error) =>
          Effect.logError("Failed to issue a tixim peer session", { cause: error.cause }).pipe(
            Effect.andThen(errorResponse(500, "internal_error")),
          ),
      }),
    );
}, Effect.orDie);
