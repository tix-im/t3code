import * as Effect from "effect/Effect";
import { DesktopIpc } from "../../src/plugins/host.ts";
import { makeForwarderSupervisor } from "./forwarders.ts";
import {
  discoverTiximProjects,
  ensureTiximEndpointForwarder,
  getTiximDeviceId,
  installTiximSshConfig,
  listTiximContexts,
  listTiximEndpoints,
  mintTiximEndpointSession,
  resolveTixCommand,
  stopTiximEndpointForwarder,
} from "./ipc.ts";
export const register = Effect.gen(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  yield* ipc.handle(discoverTiximProjects);
  yield* ipc.handle(installTiximSshConfig);
  yield* ipc.handle(listTiximContexts);
  yield* ipc.handle(listTiximEndpoints);
  yield* ipc.handle(getTiximDeviceId);
  yield* ipc.handle(mintTiximEndpointSession);
  const forwarders = yield* makeForwarderSupervisor(resolveTixCommand);
  // Handlers live as long as the app, so this runs on quit.
  yield* Effect.addFinalizer(() => forwarders.stopAll);
  yield* ipc.handle(ensureTiximEndpointForwarder(forwarders));
  yield* ipc.handle(stopTiximEndpointForwarder(forwarders));
});
