import { EnvironmentId, ExecutionEnvironmentDescriptor } from "@t3tools/contracts";
import {
  ConnectionBlockedError,
  ExternalConnections,
  orchestrationProtocolCompatibilityError,
} from "@t3tools/client-runtime/connection";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import { brokerNative } from "../../modules/tix-connection-broker/native";
import {
  createBrokerFetch,
  endpointRoute,
  endpointUrl,
} from "../../modules/tix-connection-broker/transport";
import { socketModule } from "../../modules/tix-connection-broker/webSocket";
import { Connection, Sockets } from "../../modules/connection-transport/webSocketBridge";

import { resolveAssetUrl, releaseAssets } from "./assets";
import { mapError } from "./connectionErrors";

export const providerId = "tixim.android.v1";
export const brokerFetch: typeof fetch = (input, init) =>
  createBrokerFetch(brokerNative())(input, init);
export function connectionFetch(fallback: typeof fetch): typeof fetch {
  return (input, init) =>
    endpointRoute(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
      ? brokerFetch(input, init)
      : fallback(input, init);
}

const Session = Schema.Struct({
  token: Schema.NonEmptyString,
  environmentId: EnvironmentId,
  expiresAt: Schema.String,
});
const blocked = (detail: string) => new ConnectionBlockedError({ reason: "configuration", detail });
const decodeSession = Schema.decodeUnknownSync(Session);
const decodeDescriptor = Schema.decodeUnknownSync(ExecutionEnvironmentDescriptor);

export const bootstrap = Effect.fn("TixConnection.bootstrap")(
  (grant: string, expected?: EnvironmentId) =>
    Effect.tryPromise({
      try: async (signal) => {
        const assertion = await brokerNative().bootstrap(grant);
        const response = await brokerFetch(
          endpointUrl(grant) + "/.well-known/tixim/application/bootstrap",
          {
            method: "POST",
            body: assertion,
            headers: { "content-type": "text/plain" },
            signal,
          },
        );
        if (!response.ok) {
          await response.body?.cancel();
          throw blocked(
            "T3 rejected Tix pairing. Check this server's deployment trust and the approved access in Tix.",
          );
        }
        const session = decodeSession(await response.json());
        if (expected !== undefined && session.environmentId !== expected) {
          brokerNative().release(grant);
          throw blocked(
            "The selected endpoint has a different T3 server identity. Add it as a new environment in Tix.",
          );
        }
        return session;
      },
      catch: mapError,
    }),
);

export const describe = Effect.fn("TixConnection.describe")(function* (
  grant: string,
  expected: EnvironmentId,
) {
  const descriptor = yield* Effect.tryPromise({
    try: async (signal) => {
      const response = await brokerFetch(endpointUrl(grant) + "/.well-known/t3/environment", {
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("T3 is not ready. Retry when the server is running.");
      }
      return decodeDescriptor(await response.json());
    },
    catch: mapError,
  });
  if (descriptor.environmentId !== expected)
    return yield* blocked("The T3 server identity changed during pairing.");
  const compatibility = orchestrationProtocolCompatibilityError(descriptor);
  if (compatibility !== null) return yield* compatibility;
  return descriptor;
});

export const layer = Layer.succeed(ExternalConnections, {
  resolveAssetUrl: Effect.fn("TixConnection.resolveAssetUrl")((url) =>
    Effect.tryPromise({
      try: (signal) => resolveAssetUrl(url, brokerFetch, signal),
      catch: mapError,
    }),
  ),
  prepare: Effect.fn("TixConnection.prepare")((reference, expected) =>
    reference.provider !== providerId
      ? Effect.fail(blocked("This connection provider is not installed."))
      : bootstrap(reference.reference, expected).pipe(
          Effect.map((session) => ({
            httpBaseUrl: endpointUrl(reference.reference),
            wsBaseUrl: endpointUrl(reference.reference).replace("https:", "wss:"),
            bearerToken: session.token,
          })),
        ),
  ),
  release: Effect.fn("TixConnection.release")((reference) =>
    Effect.sync(() => {
      if (reference.provider === providerId) {
        brokerNative().release(reference.reference);
        releaseAssets(reference.reference);
      }
    }),
  ),
});

export const socketLayer = Layer.effect(
  Socket.WebSocketConstructor,
  Effect.gen(function* () {
    const fallback = yield* Socket.WebSocketConstructor;
    // Delay module loading until the first brokered connection; old native clients keep URL pairing.
    let sockets: Sockets | undefined;
    yield* Effect.addFinalizer(() => Effect.sync(() => sockets?.dispose()));
    return (url, options) => {
      if (!endpointRoute(url)) return fallback(url, options);
      if (options !== undefined && typeof options !== "string" && !Array.isArray(options))
        throw new Error("Unsupported broker WebSocket options");
      sockets ??= new Sockets(socketModule(brokerNative()));
      return new Connection(sockets, url, options);
    };
  }),
);
