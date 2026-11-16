import * as Base64 from "effect/encoding/Base64";
import * as Result from "effect/Result";

export interface BrokerHttpNative {
  httpReserve(grant: string): number;
  httpOpen(
    id: number,
    path: string,
    method: string,
    headers: Record<string, string>,
    body: string | null,
  ): Promise<{
    id: number;
    status: number;
    headers: Record<string, string[]>;
  }>;
  httpRead(id: number): Promise<string | null>;
  httpCancel(id: number): void;
}

const suffix = ".tix-broker.invalid";
export function endpointUrl(grant: string): string {
  if (!/^[a-zA-Z0-9-]{1,128}$/.test(grant)) throw new Error("Invalid Tix endpoint reference");
  return `https://${grant}${suffix}`;
}
export function endpointRoute(value: string): { grant: string; path: string } | undefined {
  const url = new URL(value);
  if (!url.hostname.endsWith(suffix)) return undefined;
  if (!["https:", "wss:"].includes(url.protocol) || url.port || url.username || url.password) {
    throw new Error("Invalid Tix endpoint authority");
  }
  const grant = url.hostname.slice(0, -suffix.length);
  endpointUrl(grant);
  return { grant, path: url.pathname + url.search };
}

/** Response body is pulled from native IO one bounded chunk at a time. */
class BrokerResponse implements Response {
  readonly headers: Headers;
  readonly status: number;
  readonly statusText = "";
  readonly type: ResponseType = "basic";
  readonly redirected = false;
  readonly url: string;
  readonly ok: boolean;
  readonly [Symbol.toStringTag] = "Response";
  body: ReadableStream<Uint8Array<ArrayBuffer>> | null;
  #source: ReadableStream<Uint8Array<ArrayBuffer>> | null;
  #used = false;
  get bodyUsed() {
    return this.#used;
  }

  constructor(
    url: string,
    status: number,
    headers: Headers,
    source: ReadableStream<Uint8Array<ArrayBuffer>> | null,
  ) {
    this.url = url;
    this.status = status;
    this.headers = headers;
    this.ok = status >= 200 && status < 300;
    this.#source = source;
    this.body = this.wrap();
  }
  private wrap(): ReadableStream<Uint8Array<ArrayBuffer>> | null {
    const source = this.#source;
    if (source === null) return null;
    let reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | undefined;
    return new ReadableStream(
      {
        pull: async (controller) => {
          this.#used = true;
          reader ??= source.getReader();
          try {
            const value = await reader.read();
            if (value.done) controller.close();
            else controller.enqueue(value.value);
          } catch (error) {
            controller.error(error);
          }
        },
        cancel: async (reason) => {
          this.#used = true;
          if (reader) await reader.cancel(reason);
          else await source.cancel(reason);
        },
      },
      { highWaterMark: 0 },
    );
  }
  async arrayBuffer(): Promise<ArrayBuffer> {
    if (this.bodyUsed || this.body?.locked)
      throw new TypeError("Response body is already consumed");
    this.#used = true;
    if (this.body === null) return new ArrayBuffer(0);
    const reader = this.body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let length = 0;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        length += next.value.length;
        if (length > 32 * 1024 * 1024)
          throw new Error(
            "Response exceeds the buffered-body limit; read response.body as a stream",
          );
        chunks.push(next.value);
      }
    } catch (error) {
      await reader.cancel(error);
      throw error;
    } finally {
      reader.releaseLock();
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes.buffer;
  }
  async bytes(): Promise<Uint8Array<ArrayBuffer>> {
    return new Uint8Array(await this.arrayBuffer());
  }
  async text(): Promise<string> {
    return new TextDecoder().decode(await this.arrayBuffer());
  }
  async json(): Promise<unknown> {
    return JSON.parse(await this.text());
  }
  async blob(): Promise<Blob> {
    return new Blob([await this.arrayBuffer()], { type: this.headers.get("content-type") ?? "" });
  }
  async formData(): Promise<never> {
    throw new TypeError("Use response.body or response.text for form responses");
  }
  clone(): Response {
    if (this.bodyUsed || this.body?.locked)
      throw new TypeError("Response body is already consumed");
    if (this.#source === null)
      return new BrokerResponse(this.url, this.status, new Headers(this.headers), null);
    const [first, second] = this.#source.tee();
    this.#source = first;
    this.body = this.wrap();
    return new BrokerResponse(this.url, this.status, new Headers(this.headers), second);
  }
}

export function createBrokerFetch(native: BrokerHttpNative): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const route = endpointRoute(request.url);
    if (!route) throw new TypeError("Request does not name a Tix endpoint");
    const id = native.httpReserve(route.grant);
    let controller: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>> | undefined;
    const abort = () => {
      native.httpCancel(id);
      controller?.error(new DOMException("Request aborted", "AbortError"));
    };
    const cleanup = () => request.signal.removeEventListener("abort", abort);
    request.signal.addEventListener("abort", abort, { once: true });
    try {
      if (request.signal.aborted) throw new DOMException("Request aborted", "AbortError");
      const body = ["GET", "HEAD"].includes(request.method)
        ? null
        : Base64.encode(new Uint8Array(await request.arrayBuffer()));
      const response = await native.httpOpen(
        id,
        route.path,
        request.method,
        Object.fromEntries(request.headers.entries()),
        body,
      );
      if (request.signal.aborted) throw new DOMException("Request aborted", "AbortError");
      const headers = new Headers();
      for (const [name, values] of Object.entries(response.headers))
        for (const value of values) headers.append(name, value);
      if (request.method === "HEAD" || [204, 205, 304].includes(response.status)) {
        native.httpCancel(id);
        cleanup();
        return new BrokerResponse(request.url, response.status, headers, null);
      }
      const stream = new ReadableStream<Uint8Array<ArrayBuffer>>(
        {
          start(value) {
            controller = value;
          },
          async pull(controller) {
            try {
              const chunk = await native.httpRead(id);
              if (chunk === null) {
                cleanup();
                controller.close();
              } else controller.enqueue(new Uint8Array(Result.getOrThrow(Base64.decode(chunk))));
            } catch (error) {
              native.httpCancel(id);
              cleanup();
              controller.error(error);
            }
          },
          cancel() {
            native.httpCancel(id);
            cleanup();
          },
        },
        { highWaterMark: 0 },
      );
      return new BrokerResponse(request.url, response.status, headers, stream);
    } catch (error) {
      native.httpCancel(id);
      cleanup();
      throw error;
    }
  };
}
