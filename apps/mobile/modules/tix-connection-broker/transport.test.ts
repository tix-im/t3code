import { describe, expect, it, vi } from "vite-plus/test";
import { createBrokerFetch, endpointRoute, endpointUrl, type BrokerHttpNative } from "./transport";

function setup() {
  const chunks: Array<string | null> = ["AP+A", "aGVsbG8=", null];
  const native = {
    httpReserve: vi.fn(() => 1),
    httpOpen: vi.fn<BrokerHttpNative["httpOpen"]>(async () => ({
      id: 1,
      status: 200,
      headers: { "content-type": ["application/octet-stream"] },
    })),
    httpRead: vi.fn(async () => chunks.shift() ?? null),
    httpCancel: vi.fn(),
  };
  return { native, fetch: createBrokerFetch(native), url: endpointUrl("grant-1") };
}

describe("broker HTTP transport", () => {
  it("preserves authentication and binary bytes while pulling only requested chunks", async () => {
    const { native, fetch, url } = setup();
    const response = await fetch(url + "/api/data?cursor=2", {
      headers: { authorization: "Bearer t3-session" },
    });
    expect(native.httpOpen).toHaveBeenCalledWith(
      1,
      "/api/data?cursor=2",
      "GET",
      { authorization: "Bearer t3-session" },
      null,
    );
    expect(native.httpRead).not.toHaveBeenCalled();
    const reader = response.body!.getReader();
    expect(await reader.read()).toEqual({ done: false, value: new Uint8Array([0, 255, 128]) });
    expect(native.httpRead).toHaveBeenCalledTimes(1);
    expect(response.bodyUsed).toBe(true);
    await reader.cancel();
    expect(native.httpCancel).toHaveBeenCalledWith(1);
  });

  it("cancels an outstanding native operation before headers arrive", async () => {
    const { native, fetch, url } = setup();
    const entered = Promise.withResolvers<void>();
    const headers = Promise.withResolvers<Awaited<ReturnType<BrokerHttpNative["httpOpen"]>>>();
    native.httpOpen.mockImplementation(() => {
      entered.resolve();
      return headers.promise;
    });
    const abort = new AbortController();
    const result = fetch(url, { signal: abort.signal });
    await entered.promise;
    abort.abort();
    expect(native.httpCancel).toHaveBeenCalledWith(1);
    headers.resolve({ id: 1, status: 200, headers: {} });
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
  });

  it("cancels a response after headers and prevents further reads", async () => {
    const { native, fetch, url } = setup();
    const abort = new AbortController();
    const response = await fetch(url, { signal: abort.signal });
    abort.abort();
    await expect(response.text()).rejects.toMatchObject({ name: "AbortError" });
    expect(native.httpRead).not.toHaveBeenCalled();
  });

  it("clones an unread response and releases the native request at EOF", async () => {
    const { native, fetch, url } = setup();
    const response = await fetch(url);
    const clone = response.clone();
    const [first, second] = await Promise.all([response.bytes(), clone.bytes()]);
    expect(first).toEqual(second);
    expect([...first]).toEqual([0, 255, 128, 104, 101, 108, 108, 111]);
    expect(native.httpRead).toHaveBeenCalledTimes(3);
    expect(() => response.clone()).toThrow("consumed");
  });

  it("rejects substituted destinations before opening any stream", async () => {
    const { native, fetch } = setup();
    for (const url of [
      "https://example.com/",
      "https://bad.grant.tix-broker.invalid/",
      "https://grant.tix-broker.invalid:4433/",
      "http://grant.tix-broker.invalid/",
    ]) {
      await expect(fetch(url)).rejects.toThrow();
    }
    expect(native.httpReserve).not.toHaveBeenCalled();
    expect(() => endpointRoute("wss://user:password@grant.tix-broker.invalid/")).toThrow();
  });
});
