import * as Base64 from "effect/encoding/Base64";
import * as Result from "effect/Result";
import type { NativeModule, NativeEvents } from "../connection-transport/webSocketBridge";
import type { BrokerNative } from "./native";
import { endpointRoute } from "./transport";

export function socketModule(
  native: Pick<
    BrokerNative,
    "socketConnect" | "socketSend" | "socketClose" | "socketAcknowledge" | "addListener"
  >,
): NativeModule {
  const subscriptions: {
    [K in keyof NativeEvents]: (listener: (event: NativeEvents[K]) => void) => { remove(): void };
  } = {
    open: (listener) => native.addListener("socketOpen", listener),
    error: (listener) => native.addListener("socketError", listener),
    close: (listener) => native.addListener("socketClose", listener),
    message: (listener) =>
      native.addListener("socketMessage", (value) => {
        try {
          listener({
            id: value.id,
            ...(value.text !== null ? { text: value.text } : {}),
            ...(value.data !== null
              ? { data: new Uint8Array(Result.getOrThrow(Base64.decode(value.data))) }
              : {}),
          });
        } finally {
          native.socketAcknowledge(value.id);
        }
      }),
  };
  return {
    connect(url, protocols) {
      const route = endpointRoute(url);
      if (!route) throw new Error("WebSocket does not name a Tix endpoint");
      return native.socketConnect(route.grant, route.path, protocols);
    },
    sendText(id, text) {
      native.socketSend(id, text, null);
    },
    sendBinary(id, bytes) {
      native.socketSend(id, null, Base64.encode(bytes));
    },
    close(id, code, reason) {
      native.socketClose(id, code, reason);
    },
    addListener(event, listener) {
      return subscriptions[event](listener);
    },
  };
}
