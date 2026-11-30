import type { EnvironmentId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ConnectionBlockedError, type ConnectionAttemptError } from "./model.ts";

export const ExternalConnectionReference = Schema.Struct({
  provider: Schema.String,
  reference: Schema.String,
});
export type ExternalConnectionReference = typeof ExternalConnectionReference.Type;

export interface ExternalConnectionProvider {
  readonly prepare: (
    reference: ExternalConnectionReference,
    expectedEnvironmentId: EnvironmentId,
  ) => Effect.Effect<
    { readonly httpBaseUrl: string; readonly wsBaseUrl: string; readonly bearerToken: string },
    ConnectionAttemptError
  >;
  readonly release: (reference: ExternalConnectionReference) => Effect.Effect<void>;
  readonly resolveAssetUrl?: (url: string) => Effect.Effect<string, ConnectionAttemptError>;
}

/** Plugins own selection, consent, transport registration and bootstrap. */
export class ExternalConnections extends Context.Reference<ExternalConnectionProvider>(
  "@t3tools/client-runtime/connection/ExternalConnections",
  {
    defaultValue: () => ({
      prepare: () =>
        Effect.fail(
          new ConnectionBlockedError({
            reason: "unsupported",
            detail: "Install or enable the connection provider used by this environment.",
          }),
        ),
      release: () => Effect.void,
    }),
  },
) {}
