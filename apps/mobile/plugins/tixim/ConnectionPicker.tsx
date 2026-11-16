import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
  EnvironmentRegistry,
} from "@t3tools/client-runtime/connection";
import { createRuntimeCommand } from "@t3tools/client-runtime/state/runtime";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { useEffect, useState } from "react";
import { Platform, View } from "react-native";
import { brokerNative } from "../../modules/tix-connection-broker/native";
import { endpointUrl } from "../../modules/tix-connection-broker/transport";
import {
  AppText,
  Button,
  Dialog,
  connectionAtomRuntime,
  useAtomCommand,
} from "../../src/plugins/host";
import { bootstrap, describe, providerId } from "./connection";
import { mapError } from "./connectionErrors";

const connect = createRuntimeCommand(connectionAtomRuntime, {
  label: "Connect through Tix",
  execute: Effect.fn("TixConnection.select")(function* (handoff: string | undefined) {
    const grant = yield* Effect.tryPromise({
      try: () =>
        handoff === undefined
          ? brokerNative().selectEndpoint("t3-code", "approval-required")
          : brokerNative().consumeHandoff(handoff),
      catch: mapError,
    });
    const session = yield* bootstrap(grant);
    const descriptor = yield* describe(grant, session.environmentId);
    const connectionId = `${providerId}:${grant}`;
    const target = new BearerConnectionTarget({
      connectionId,
      environmentId: session.environmentId,
      label: descriptor.label,
    });
    const profile = new BearerConnectionProfile({
      connectionId,
      environmentId: session.environmentId,
      label: descriptor.label,
      httpBaseUrl: endpointUrl(grant),
      wsBaseUrl: endpointUrl(grant).replace("https:", "wss:"),
      external: { provider: providerId, reference: grant },
    });
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    yield* registry.register(
      new BearerConnectionRegistration({
        target,
        profile,
        credential: new BearerConnectionCredential({ token: session.token }),
      }),
    );
    yield* registry.setEnabled(session.environmentId, true);
  }),
});

export function ConnectionPicker({ onConnected }: { onConnected: () => void }) {
  const run = useAtomCommand(connect, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (Platform.OS !== "android") return null;
  return (
    <View className="gap-2">
      <Button
        label="Connect through Tix"
        loading={busy}
        onPress={() => {
          setBusy(true);
          setError(null);
          void run(undefined).then((result) => {
            setBusy(false);
            if (result._tag === "Success") onConnected();
            else {
              const error = Cause.squash(result.cause);
              setError(error instanceof Error ? error.message : String(error));
            }
          });
        }}
      />
      <AppText accessibilityLiveRegion="polite" className="px-4 text-sm text-foreground-muted">
        {error ??
          "Choose a Tixim server and approve access in Tix. Tix keeps your daemon credentials."}
      </AppText>
    </View>
  );
}

export function ConnectionEvents() {
  const run = useAtomCommand(connect, { reportFailure: false });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own the native handoff listener only while the plugin is mounted.
  useEffect(() => {
    if (Platform.OS !== "android") return;
    let native: ReturnType<typeof brokerNative>;
    try {
      native = brokerNative();
    } catch {
      return;
    }
    const receive = () => {
      const reference = native.takeHandoff();
      if (reference === null) return;
      void run(reference).then((result) => {
        if (result._tag === "Failure") {
          const error = Cause.squash(result.cause);
          Dialog.alert(
            "Tix connection failed",
            error instanceof Error ? error.message : "Return to Tix and open this server again.",
          );
        }
      });
    };
    const subscription = native.addListener("handoff", receive);
    receive();
    return () => subscription.remove();
  }, [run]);
  return null;
}
