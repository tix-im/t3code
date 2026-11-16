import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as ApplicationBootstrap from "./ApplicationBootstrap.ts";

const handler = Effect.fn("TiximApplicationHttp.handle")(
  function* (operation: "redeem" | "revoke") {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const service = yield* ApplicationBootstrap.ApplicationBootstrap;
    const assertion = yield* request.text;
    const result =
      operation === "redeem"
        ? yield* service.redeem(assertion)
        : yield* service.revoke(assertion).pipe(Effect.as({ revoked: true }));
    return yield* HttpServerResponse.json(result, { headers: { "cache-control": "no-store" } });
  },
  Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.kibibytes(16)),
  Effect.orElseSucceed(() =>
    HttpServerResponse.empty({ status: 403, headers: { "cache-control": "no-store" } }),
  ),
);

export const layer = Layer.unwrap(
  Effect.map(ApplicationBootstrap.ApplicationBootstrap, (service) =>
    Layer.mergeAll(
      HttpRouter.add(
        "POST",
        "/.well-known/tixim/application/bootstrap",
        handler("redeem").pipe(
          Effect.provideService(ApplicationBootstrap.ApplicationBootstrap, service),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/.well-known/tixim/application/revoke",
        handler("revoke").pipe(
          Effect.provideService(ApplicationBootstrap.ApplicationBootstrap, service),
        ),
      ),
    ),
  ),
).pipe(Layer.provide(ApplicationBootstrap.layer));
