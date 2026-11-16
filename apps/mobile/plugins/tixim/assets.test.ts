import { beforeEach, expect, it, vi } from "vite-plus/test";
const storage = vi.hoisted(() => new Map<string, Uint8Array[]>());
vi.mock("expo-crypto", () => ({ randomUUID: () => "test-asset" }));
vi.mock("expo-file-system", () => {
  class Directory {
    uri = "file:///private-cache";
    create() {}
    list() {
      return [];
    }
  }
  class File {
    readonly uri: string;
    constructor(_directory: Directory, name: string) {
      this.uri = `file:///private-cache/${name}`;
    }
    get exists() {
      return storage.has(this.uri);
    }
    create() {
      storage.set(this.uri, []);
    }
    delete() {
      storage.delete(this.uri);
    }
    writableStream() {
      return new WritableStream<Uint8Array>({
        write: (chunk) => {
          storage.get(this.uri)!.push(chunk);
        },
      });
    }
  }
  return { Directory, File, Paths: { cache: "file:///private-cache" } };
});
import { releaseAssets, resolveAssetUrl } from "./assets";
import { endpointUrl } from "../../modules/tix-connection-broker/transport";
beforeEach(() => {
  releaseAssets("test-grant");
  storage.clear();
});

it("streams an authorized broker asset into a native-readable file and removes it on release", async () => {
  const requested: string[] = [];
  const fetchAsset: typeof fetch = async (input) => {
    requested.push(String(input));
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([0, 128]));
          controller.enqueue(new Uint8Array([255]));
          controller.close();
        },
      }),
    );
  };
  const url = endpointUrl("test-grant") + "/assets/image?signature=approved";
  const uri = await resolveAssetUrl(url, fetchAsset, new AbortController().signal);
  expect(uri).toMatch(/^file:/);
  expect(storage.get(uri)?.flatMap((chunk) => [...chunk])).toEqual([0, 128, 255]);
  expect(await resolveAssetUrl(url, fetchAsset, new AbortController().signal)).toBe(uri);
  expect(requested).toEqual([url]);
  releaseAssets("test-grant");
  expect(storage.size).toBe(0);
});

it("leaves ordinary URLs unchanged and deletes partial files when a stream fails", async () => {
  const fetchAsset: typeof fetch = async () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          controller.error(new Error("connection lost"));
        },
      }),
    );
  expect(
    await resolveAssetUrl(
      "https://ordinary.example/image",
      fetchAsset,
      new AbortController().signal,
    ),
  ).toBe("https://ordinary.example/image");
  await expect(
    resolveAssetUrl(endpointUrl("test-grant") + "/asset", fetchAsset, new AbortController().signal),
  ).rejects.toThrow("connection lost");
  expect(storage.size).toBe(0);
});
