import * as Layer from "effect/Layer";
import { pluginActive } from "./active.ts";
import * as TiximHttp from "./tixim/http.ts";
import * as TiximPeerSessions from "./tixim/TiximPeerSessions.ts";

/** HTTP routes plugins add to the server's router. */
export const pluginRoutes = pluginActive
  ? TiximHttp.layer.pipe(Layer.provide(TiximPeerSessions.layer))
  : Layer.empty;
