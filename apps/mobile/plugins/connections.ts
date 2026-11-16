import { pluginContract } from "@t3tools/contracts";
import * as Layer from "effect/Layer";
import * as Socket from "effect/socket/Socket";
import { Platform } from "react-native";
import * as TixConnection from "./tixim/connection";

const enabled = pluginContract.enabled && Platform.OS === "android";
export function adaptFetch(fallback: typeof fetch): typeof fetch {
  return enabled ? TixConnection.connectionFetch(fallback) : fallback;
}
export const connectionFetch = adaptFetch(fetch);
export const layer = enabled ? TixConnection.layer : Layer.empty;
export function socketLayer(base: Layer.Layer<Socket.WebSocketConstructor>) {
  return enabled ? TixConnection.socketLayer.pipe(Layer.provide(base)) : base;
}
