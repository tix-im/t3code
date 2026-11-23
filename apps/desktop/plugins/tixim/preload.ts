import type { PluginDesktopBridge } from "@t3tools/contracts";
import * as Channels from "./channels.ts";
type Bridge = Required<PluginDesktopBridge>;
export function createBridge(
  invoke: (channel: string, payload?: unknown) => Promise<unknown>,
): PluginDesktopBridge {
  return {
    discoverTiximProjects: () =>
      invoke(Channels.DISCOVER_TIXIM_PROJECTS_CHANNEL) as ReturnType<
        Bridge["discoverTiximProjects"]
      >,
    installTiximSshConfig: () => invoke(Channels.INSTALL_TIXIM_SSH_CONFIG_CHANNEL) as Promise<void>,
    listTiximContexts: () =>
      invoke(Channels.LIST_TIXIM_CONTEXTS_CHANNEL) as ReturnType<Bridge["listTiximContexts"]>,
    listTiximEndpoints: (context) =>
      invoke(Channels.LIST_TIXIM_ENDPOINTS_CHANNEL, { context }) as ReturnType<
        Bridge["listTiximEndpoints"]
      >,
    getTiximDeviceId: () =>
      invoke(Channels.GET_TIXIM_DEVICE_ID_CHANNEL) as ReturnType<Bridge["getTiximDeviceId"]>,
    ensureTiximEndpointForwarder: (endpoint) =>
      invoke(Channels.ENSURE_TIXIM_ENDPOINT_FORWARDER_CHANNEL, endpoint) as ReturnType<
        Bridge["ensureTiximEndpointForwarder"]
      >,
    stopTiximEndpointForwarder: (endpoint) =>
      invoke(Channels.STOP_TIXIM_ENDPOINT_FORWARDER_CHANNEL, endpoint) as Promise<void>,
    mintTiximEndpointSession: (input) =>
      invoke(Channels.MINT_TIXIM_ENDPOINT_SESSION_CHANNEL, input) as ReturnType<
        Bridge["mintTiximEndpointSession"]
      >,
  };
}
