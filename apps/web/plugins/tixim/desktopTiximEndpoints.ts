import type { DesktopBridge } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import { formatDesktopTiximError } from "./desktopTiximProjects";

class DesktopTiximEndpointQueryError extends Schema.TaggedError<DesktopTiximEndpointQueryError>()(
  "DesktopTiximEndpointQueryError",
  { cause: Schema.Defect(), fallback: Schema.String },
) {
  override get message(): string {
    return formatDesktopTiximError(this.cause, this.fallback);
  }
}

function bridge(): DesktopBridge | undefined {
  return typeof window === "undefined" ? undefined : window.desktopBridge;
}

const query = <A>(run: (() => Promise<A>) | undefined, fallback: string, empty: A) =>
  run === undefined
    ? Effect.succeed(empty)
    : Effect.tryPromise({
        try: run,
        catch: (cause) => new DesktopTiximEndpointQueryError({ cause, fallback }),
      });

export const desktopTiximContextsAtom = Atom.make(
  Effect.suspend(() => query(bridge()?.listTiximContexts, "Failed to list tix contexts.", [])),
).pipe(Atom.withLabel("desktop:tixim-contexts"));

export const desktopTiximEndpointsAtom = Atom.family((context: string) =>
  Atom.make(
    Effect.suspend(() => {
      const list = bridge()?.listTiximEndpoints;
      return query(
        list === undefined ? undefined : () => list(context),
        "Failed to list Tixim endpoints.",
        [],
      );
    }),
  ).pipe(Atom.withLabel(`desktop:tixim-endpoints:${context}`)),
);

export const desktopTiximDeviceIdAtom = Atom.make(
  Effect.suspend(() => query(bridge()?.getTiximDeviceId, "Failed to read the device id.", null)),
).pipe(Atom.keepAlive, Atom.withLabel("desktop:tixim-device-id"));
