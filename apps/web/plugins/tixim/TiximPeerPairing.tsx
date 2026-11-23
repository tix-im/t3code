import type { PluginPairingMethodProps } from "../../src/plugins/api";
import { Button, resolvePrimaryEnvironmentHttpUrl } from "../../src/plugins/host";

/** Signs this browser in as the tixim device whose forwarder it reached the server through. */
async function signInWithTiximPeer() {
  const response = await fetch(resolvePrimaryEnvironmentHttpUrl("/api/auth/tixim-peer/session"), {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "browser" }),
  });
  if (response.status === 404) {
    throw new Error("This connection does not come through tixim, so it has no device identity.");
  }
  if (response.status === 403) {
    throw new Error(
      "Tixim sign-in only works through this device's tixim forwarder, and only where the environment allows remote clients.",
    );
  }
  if (!response.ok) throw new Error(`Tixim sign-in failed (HTTP ${response.status}).`);
}

export function TiximPeerPairing({ disabled, pair }: PluginPairingMethodProps) {
  return (
    <Button
      disabled={disabled}
      onClick={() => void pair(signInWithTiximPeer)}
      size="sm"
      variant="outline"
    >
      Sign in with this device's Tixim identity
    </Button>
  );
}
