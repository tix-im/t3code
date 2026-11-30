import { describe, expect, it, vi } from "vite-plus/test";
import { Connection, Sockets } from "../connection-transport/webSocketBridge";
import type { BrokerNative } from "./native";
import { socketModule } from "./webSocket";

function setup() {
  const listeners = new Map<string, (event: never) => void>();
  const native = {
    socketConnect: vi.fn(() => 7),
    socketSend: vi.fn(),
    socketClose: vi.fn(),
    socketAcknowledge: vi.fn(),
    addListener: (name: string, callback: (event: never) => void) => {
      listeners.set(name, callback);
      return { remove: () => listeners.delete(name) };
    },
  } satisfies Pick<
    BrokerNative,
    "socketConnect" | "socketSend" | "socketClose" | "socketAcknowledge" | "addListener"
  >;
  const sockets = new Sockets(socketModule(native));
  const socket = new Connection(sockets, "wss://grant-1.tix-broker.invalid/ws?ticket=t3-ticket", [
    "t3",
  ]);
  const emit = (name: string, value: Record<string, unknown>) =>
    listeners.get(name)?.(value as never);
  return { native, socket, sockets, emit, listeners };
}

describe("broker WebSocket transport", () => {
  it("preserves upgrade tickets and binary frames, acknowledging only after JS dispatch", () => {
    const { native, socket, sockets, emit, listeners } = setup();
    expect(native.socketConnect).toHaveBeenCalledWith("grant-1", "/ws?ticket=t3-ticket", ["t3"]);
    const delivered: unknown[] = [];
    socket.addEventListener("message", (event) => {
      expect(native.socketAcknowledge).not.toHaveBeenCalled();
      delivered.push(event.data);
    });
    emit("socketOpen", { id: 7 });
    emit("socketMessage", { id: 7, text: null, data: "AP+A" });
    expect(delivered).toEqual([new Uint8Array([0, 255, 128])]);
    expect(native.socketAcknowledge).toHaveBeenCalledWith(7);
    socket.send(new Uint8Array([0, 255, 128]));
    expect(native.socketSend).toHaveBeenCalledWith(7, null, "AP+A");
    sockets.dispose();
    expect(listeners.size).toBe(0);
    expect(native.socketClose).toHaveBeenCalledWith(7, 1001, "");
    expect(socket.readyState).toBe(Connection.CLOSED);
  });

  it("acknowledges late frames after cancellation and does not deliver them", () => {
    const { native, socket, emit } = setup();
    const receive = vi.fn();
    socket.addEventListener("message", receive);
    emit("socketOpen", { id: 7 });
    socket.close();
    emit("socketMessage", { id: 7, text: "late", data: null });
    expect(receive).not.toHaveBeenCalled();
    expect(native.socketAcknowledge).toHaveBeenCalledWith(7);
  });
});
