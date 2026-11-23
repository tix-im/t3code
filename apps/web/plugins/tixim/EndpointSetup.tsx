import { useEffect, useState } from "react";
import { RefreshCwIcon } from "lucide-react";
import type { DesktopTiximEndpoint, TiximContext } from "@t3tools/contracts";
import type { PluginConnectionSetupProps } from "../../src/plugins/api";
import {
  Alert,
  AlertDescription,
  Button,
  CopyValueButton,
  cn,
  useEnvironmentQuery,
} from "../../src/plugins/host";
import {
  desktopTiximContextsAtom,
  desktopTiximDeviceIdAtom,
  desktopTiximEndpointsAtom,
} from "./desktopTiximEndpoints";
import { browserForwardHint, peerAllowCommand } from "./endpointGateway";
import { endpointRows } from "./endpointSetup.logic";

const NO_CONTEXTS: ReadonlyArray<TiximContext> = [];
const NO_ENDPOINTS: ReadonlyArray<DesktopTiximEndpoint> = [];

export function EndpointSetup({
  desktopBridge,
  busy,
  error,
  connectPlugin,
  savedPluginConnections,
}: PluginConnectionSetupProps) {
  if (desktopBridge?.listTiximEndpoints === undefined) {
    return (
      <p className="text-xs text-muted-foreground">
        Tixim endpoints connect through the desktop app.{" "}
        {browserForwardHint("<service>/<endpoint>")}
      </p>
    );
  }
  return (
    <DesktopEndpointSetup
      busy={busy}
      error={error}
      connectPlugin={connectPlugin}
      savedPluginConnections={savedPluginConnections}
    />
  );
}

function DesktopEndpointSetup({
  busy,
  error,
  connectPlugin,
  savedPluginConnections,
}: Pick<
  PluginConnectionSetupProps,
  "busy" | "error" | "connectPlugin" | "savedPluginConnections"
>) {
  const [context, setContext] = useState("");
  const contexts = useEnvironmentQuery(desktopTiximContextsAtom);
  const endpoints = useEnvironmentQuery(desktopTiximEndpointsAtom(context));
  const deviceId = useEnvironmentQuery(desktopTiximDeviceIdAtom);
  const refreshEndpoints = endpoints.refresh;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reruns `tix endpoint ls` through the bridge each time the card is shown
  useEffect(() => {
    refreshEndpoints();
  }, [refreshEndpoints]);
  const contextOptions = contexts.data ?? NO_CONTEXTS;
  const rows = endpointRows(endpoints.data ?? NO_ENDPOINTS, context, savedPluginConnections);
  const listError = endpoints.error ?? contexts.error;
  const device = deviceId.data ?? null;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-medium text-foreground">Tixim endpoints</span>
        <div className="flex items-center gap-2">
          {contextOptions.length > 1 ? (
            <select
              aria-label="tix context"
              className="h-7 rounded-md border border-border bg-background px-2 text-xs"
              value={context}
              disabled={busy}
              onChange={(event) => setContext(event.currentTarget.value)}
            >
              {contextOptions.map((option) => (
                <option key={option.name} value={option.name}>
                  {option.label}
                </option>
              ))}
            </select>
          ) : null}
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={busy || endpoints.isPending}
            onClick={() => {
              contexts.refresh();
              endpoints.refresh();
            }}
          >
            <RefreshCwIcon
              aria-hidden
              className={cn("size-3", endpoints.isPending && "animate-spin")}
            />
            Refresh
          </Button>
        </div>
      </div>
      {endpoints.isPending && endpoints.data === null ? (
        <p className="text-xs text-muted-foreground">Loading endpoints…</p>
      ) : rows.length > 0 ? (
        <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
          {rows.map((row) => (
            <li key={row.endpoint.target} className="flex items-center gap-3 px-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-foreground">
                  {row.endpoint.service}
                  {row.endpoint.instance ? ` · ${row.endpoint.instance}` : ""}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {row.endpoint.name} · {row.endpoint.bound ? "running" : "stopped"}
                </span>
              </span>
              {row.saved ? (
                <span className="text-xs text-muted-foreground">Added</span>
              ) : (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void connectPlugin({ options: row.options, title: row.title })}
                >
                  Connect
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : listError === null ? (
        <p className="text-xs text-muted-foreground">No T3 endpoints found in this context.</p>
      ) : null}
      {device === null ? null : (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="shrink-0">This device</span>
          <code className="min-w-0 flex-1 truncate font-mono">{device}</code>
          <CopyValueButton value={device} label="Copy device id" />
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        If an endpoint refuses this device, its operator allows it with{" "}
        <code className="font-mono">{peerAllowCommand("<service>/<endpoint>", device)}</code>.
      </p>
      {error || listError ? (
        <Alert variant="error">
          <AlertDescription>{error ?? listError}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}
