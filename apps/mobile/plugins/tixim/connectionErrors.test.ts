import { describe, expect, it } from "vite-plus/test";
import { mapError } from "./connectionErrors";

describe("Tix connection errors", () => {
  it.each([
    ["brokerMissing", "Install Tix"],
    ["incompatibleBroker", "Update Tix"],
    ["consentCancelled", "Connect through Tix"],
    ["selectionExpired", "Connect through Tix"],
  ])("requires an explicit user action for %s", (code, action) => {
    const error = mapError(Object.assign(new Error("Reconnect through Tix"), { code }));
    expect(error._tag).toBe("ConnectionBlockedError");
    expect(error.detail).toContain(action);
  });

  it("retries transport loss but preserves revocation and prior identity failures", () => {
    expect(
      mapError(Object.assign(new Error("Tix disconnected"), { code: "brokerDisconnected" }))._tag,
    ).toBe("ConnectionTransientError");
    const revoked = mapError(new Error("Application access was revoked"));
    expect(revoked._tag).toBe("ConnectionBlockedError");
    expect(mapError(revoked)).toBe(revoked);
  });
});
