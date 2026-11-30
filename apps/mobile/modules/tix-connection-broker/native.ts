import { requireOptionalNativeModule } from "expo";
import type { BrokerHttpNative } from "./transport";

export interface BrokerEvents {
  handoff: { reference: string };
  state: { grant?: string; state: string };
  socketOpen: { id: number };
  socketMessage: { id: number; text: string | null; data: string | null };
  socketError: { id: number; message: string };
  socketClose: { id: number; code: number; reason: string; wasClean: boolean };
}
export interface BrokerNative extends BrokerHttpNative {
  takeHandoff(): string | null;
  consumeHandoff(reference: string): Promise<string>;
  selectEndpoint(application: string, access: string): Promise<string>;
  bootstrap(grant: string): Promise<string>;
  revoke(grant: string): Promise<void>;
  release(grant: string): void;
  socketConnect(grant: string, path: string, protocols: readonly string[]): number;
  socketSend(id: number, text: string | null, data: string | null): void;
  socketClose(id: number, code: number, reason: string): void;
  socketAcknowledge(id: number): void;
  addListener<K extends keyof BrokerEvents>(
    event: K,
    listener: (value: BrokerEvents[K]) => void,
  ): { remove(): void };
}
export function brokerNative(): BrokerNative {
  const native = requireOptionalNativeModule<BrokerNative>("TixConnectionBroker");
  if (native === null) throw new Error("Install a T3 Android build with Tix connection support.");
  return native;
}
