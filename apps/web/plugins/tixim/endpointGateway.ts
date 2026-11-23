import type { ClientCapabilities } from "@t3tools/client-runtime/platform";
import {
  ConnectionBlockedError,
  type ConnectionAttemptError,
  ConnectionTransientError,
} from "@t3tools/client-runtime/connection";
import type { DesktopBridge, DesktopTiximEndpointRef } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { formatDesktopTiximError } from "./desktopTiximProjects";

export const TIXIM_PLUGIN_ID = "tixim";

class EndpointBridgeError extends Schema.TaggedError<EndpointBridgeError>()("EndpointBridgeError", {
  cause: Schema.Defect(),
}) {}

type EndpointBridge = Pick<
  DesktopBridge,
  | "ensureTiximEndpointForwarder"
  | "stopTiximEndpointForwarder"
  | "mintTiximEndpointSession"
  | "getTiximDeviceId"
>;

function endpointRef(options: Readonly<Record<string, string>>): DesktopTiximEndpointRef {
  return { context: options.context ?? "", target: options.target ?? "" };
}

export function browserForwardHint(target: string): string {
  return `In a browser, run \`tix endpoint forward ${target} --listen 127.0.0.1:0\` on this machine and open the address it prints.`;
}

export function peerAllowCommand(target: string, deviceId: string | null): string {
  return `tix endpoint peer add ${target} ${deviceId ?? "<device-id>"}`;
}

/** Turns a desktop bridge failure into the connection error it stands for. */
function endpointConnectionError(
  cause: unknown,
  target: string,
  deviceId: string | null,
): ConnectionAttemptError {
  const raw = cause instanceof Error ? cause.message : String(cause);
  const detail = formatDesktopTiximError(cause, "The Tixim endpoint is unavailable.");
  if (raw.includes("[tix_not_found]")) {
    return new ConnectionBlockedError({ reason: "configuration", detail });
  }
  if (raw.includes("[tixim_peer_rejected]")) {
    return new ConnectionBlockedError({
      reason: "permission",
      detail: `${target} refused this device. Its operator can allow it with \`${peerAllowCommand(target, deviceId)}\`.`,
    });
  }
  if (raw.includes("[tixim_mint_unsupported]")) {
    return new ConnectionBlockedError({
      reason: "unsupported",
      detail: `The T3 server behind ${target} cannot issue Tixim endpoint sessions. Update it.`,
    });
  }
  // Tixim resets the stream when the endpoint does not allow this device.
  if (raw.includes("[tixim_unreachable]")) {
    return new ConnectionTransientError({
      reason: "remote-unavailable",
      detail: `${target} did not answer through the forwarder. If it does not know this device yet, its operator can allow it with \`${peerAllowCommand(target, deviceId)}\`.`,
    });
  }
  return new ConnectionTransientError({ reason: "endpoint-unavailable", detail });
}

export function makeTiximEndpointGateway(
  getBridge: () => EndpointBridge | undefined,
): ClientCapabilities.PluginConnectionGatewayService {
  const deviceId = (bridge: EndpointBridge) =>
    Effect.promise(() => bridge.getTiximDeviceId?.().catch(() => null) ?? Promise.resolve(null));
  return {
    prepare: Effect.fn("tixim.endpointGateway.prepare")(function* (input) {
      const endpoint = endpointRef(input.options);
      const bridge = getBridge();
      const ensure = bridge?.ensureTiximEndpointForwarder;
      const mint = bridge?.mintTiximEndpointSession;
      if (bridge === undefined || ensure === undefined || mint === undefined) {
        return yield* new ConnectionBlockedError({
          reason: "unsupported",
          detail: `Tixim endpoints connect through the desktop app. ${browserForwardHint(endpoint.target)}`,
        });
      }
      const fail = (error: EndpointBridgeError) =>
        deviceId(bridge).pipe(
          Effect.flatMap((id) =>
            Effect.fail(endpointConnectionError(error.cause, endpoint.target, id)),
          ),
        );
      const forwarder = yield* Effect.tryPromise({
        try: () => ensure(endpoint),
        catch: (cause) => new EndpointBridgeError({ cause }),
      }).pipe(Effect.catch(fail));
      const bearerToken =
        input.bearerToken ??
        (yield* Effect.tryPromise({
          try: () =>
            mint({
              httpBaseUrl: forwarder.httpBaseUrl,
              label: input.clientMetadata.label ?? "T3 Code desktop",
            }),
          catch: (cause) => new EndpointBridgeError({ cause }),
        }).pipe(
          Effect.catch(fail),
          Effect.map((session) => session.sessionToken),
        ));
      return { httpBaseUrl: forwarder.httpBaseUrl, wsBaseUrl: forwarder.wsBaseUrl, bearerToken };
    }),
    disconnect: Effect.fn("tixim.endpointGateway.disconnect")(function* (input) {
      const stop = getBridge()?.stopTiximEndpointForwarder;
      if (stop === undefined) return;
      yield* Effect.tryPromise({
        try: () => stop(endpointRef(input.options)),
        catch: (cause) =>
          new ConnectionTransientError({
            reason: "endpoint-unavailable",
            detail: formatDesktopTiximError(cause, "Could not stop the Tixim forwarder."),
          }),
      });
    }),
  };
}
