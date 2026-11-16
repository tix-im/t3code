import { randomUUID } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { endpointRoute } from "../../modules/tix-connection-broker/transport";

const maximumBytes = 256 * 1024 * 1024;
const retentionMs = 60 * 60_000;
const entries = new Map<string, { file: File; expires: number; grant: string }>();

export async function resolveAssetUrl(url: string, fetchAsset: typeof fetch, signal: AbortSignal) {
  const route = endpointRoute(url);
  if (!route) return url;
  const directory = new Directory(Paths.cache, "tix-application-assets");
  directory.create({ idempotent: true, intermediates: true });
  const now = Date.now();
  for (const file of directory.list()) {
    const created = Number(file.name.split("-", 1)[0]);
    if (created > 0 && now - created > retentionMs) file.delete();
  }
  for (const [key, entry] of entries) {
    if (entry.expires <= now || !entry.file.exists) entries.delete(key);
  }
  const cached = entries.get(url);
  if (cached) return cached.file.uri;
  const response = await fetchAsset(url, { signal });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("The server could not provide this attachment. Reconnect and try again.");
  }
  const file = new File(directory, `${now}-${randomUUID()}`);
  try {
    file.create();
    let received = 0;
    await response.body
      .pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            received += chunk.byteLength;
            if (received > maximumBytes)
              throw new Error("This attachment exceeds the 256 MiB mobile cache limit.");
            controller.enqueue(chunk);
          },
        }),
      )
      .pipeTo(file.writableStream(), { signal });
    entries.set(url, { file, expires: now + retentionMs, grant: route.grant });
    return file.uri;
  } catch (error) {
    if (file.exists) file.delete();
    throw error;
  }
}

export function releaseAssets(grant: string) {
  for (const [url, entry] of entries) {
    if (entry.grant !== grant) continue;
    entries.delete(url);
    if (entry.file.exists) entry.file.delete();
  }
}
