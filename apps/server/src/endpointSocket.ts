// A Node unix listener hands raw sockets to the Node HTTP server the Effect layer wraps.
// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- the preamble deadline lives in a Node socket callback.
import * as NodeFS from "node:fs";
import type * as NodeHttp from "node:http";
import * as NodeNet from "node:net";

import type { ServerAuthBootstrapMethod } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";


/** What a transport's preamble parser makes of the bytes a connection has sent so far. */
export type EndpointPreamble =
  | { readonly _tag: "Incomplete" }
  | { readonly _tag: "Invalid" }
  | { readonly _tag: "Complete"; readonly length: number; readonly identity: string };

/** A local transport whose daemon proxies each remote stream to the endpoint socket. */
export interface EndpointTransport {
  /** Used when the server is started without an explicit endpoint socket. */
  readonly defaultSocketPath: string | undefined;
  /** Offered to requests that arrive over the endpoint socket. */
  readonly bootstrapMethods: ReadonlyArray<ServerAuthBootstrapMethod>;
  /** Every connection must start with a complete preamble; anything else is dropped. */
  readonly parsePreamble: (bytes: Uint8Array) => EndpointPreamble;
}

export interface TransportIdentity {
  /** Stable, transport-qualified peer identity, such as `tixim-peer:<hex>`. */
  readonly id: string;
  readonly bootstrapMethods: ReadonlyArray<ServerAuthBootstrapMethod>;
}

export class EndpointSocketListenError extends Schema.TaggedError<EndpointSocketListenError>()(
  "EndpointSocketListenError",
  {
    path: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to listen on the endpoint socket ${this.path}.`;
  }
}

const MAX_PREAMBLE_BYTES = 64 * 1024;
const PREAMBLE_TIMEOUT_MS = 10_000;
// The transport daemon may run as another user in the socket's group.
const SOCKET_MODE = 0o660;

// Null marks an endpoint connection served without a preamble parser.
const endpointConnections = new WeakMap<object, TransportIdentity | null>();

const requestSocket = (request: HttpServerRequest.HttpServerRequest): object | undefined => {
  const socket = (request.source as { readonly socket?: unknown } | undefined)?.socket;
  return typeof socket === "object" && socket !== null ? socket : undefined;
};

/** The identity the endpoint transport proved for this request's connection; never set over TCP. */
export const transportIdentity = (
  request: HttpServerRequest.HttpServerRequest,
): TransportIdentity | undefined => {
  const socket = requestSocket(request);
  return socket === undefined ? undefined : (endpointConnections.get(socket) ?? undefined);
};

/** Whether the connection came through the endpoint socket rather than TCP. */
export const isEndpointConnection = (socket: NodeNet.Socket): boolean =>
  endpointConnections.has(socket);

/** Records that `socket` arrived over the endpoint socket, with the identity its preamble proved. */
export const markEndpointConnection = (socket: object, identity: TransportIdentity | null) => {
  endpointConnections.set(socket, identity);
};

const handOver = (
  server: NodeHttp.Server,
  socket: NodeNet.Socket,
  identity: TransportIdentity | null,
  rest?: Uint8Array,
) => {
  markEndpointConnection(socket, identity);
  if (rest !== undefined && rest.length > 0) socket.unshift(rest);
  server.emit("connection", socket);
  socket.resume();
};

const acceptConnection = (
  server: NodeHttp.Server,
  socket: NodeNet.Socket,
  transport: EndpointTransport | undefined,
) => {
  if (transport === undefined) return handOver(server, socket, null);
  let buffered: Buffer = Buffer.alloc(0);
  const reject = () => {
    cleanup();
    socket.destroy();
  };
  const timer = setTimeout(reject, PREAMBLE_TIMEOUT_MS);
  const onData = (chunk: Buffer) => {
    buffered = buffered.length === 0 ? chunk : Buffer.concat([buffered, chunk]);
    const preamble = transport.parsePreamble(buffered);
    if (preamble._tag === "Incomplete") {
      if (buffered.length > MAX_PREAMBLE_BYTES) reject();
      return;
    }
    if (preamble._tag === "Invalid") return reject();
    cleanup();
    socket.pause();
    handOver(
      server,
      socket,
      { id: preamble.identity, bootstrapMethods: transport.bootstrapMethods },
      buffered.subarray(preamble.length),
    );
  };
  function cleanup() {
    clearTimeout(timer);
    socket.off("data", onData);
    socket.off("error", reject);
    socket.off("end", reject);
  }
  socket.on("data", onData);
  socket.on("error", reject);
  socket.on("end", reject);
};

const removeStaleSocket = (path: string) => {
  const stat = NodeFS.lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return;
  if (!stat.isSocket()) throw new Error("The endpoint socket path exists and is not a socket.");
  NodeFS.unlinkSync(path);
};

/** Serves `server` on a unix socket too, for as long as the current scope lives. */
export const serveEndpointSocket = Effect.fn("EndpointSocket.serve")(function* (
  server: NodeHttp.Server,
  options: { readonly path: string; readonly transport: EndpointTransport | undefined },
) {
  const { path, transport } = options;
  yield* Effect.acquireRelease(
    Effect.callback<NodeNet.Server, EndpointSocketListenError>((resume) => {
      // Like Node's HTTP server, so a client that half-closes after its request still gets the reply.
      const listener = NodeNet.createServer({ allowHalfOpen: true }, (socket) =>
        acceptConnection(server, socket, transport),
      );
      let listening = false;
      listener.on("error", (cause) => {
        if (!listening) resume(Effect.fail(new EndpointSocketListenError({ path, cause })));
      });
      try {
        removeStaleSocket(path);
      } catch (cause) {
        return resume(Effect.fail(new EndpointSocketListenError({ path, cause })));
      }
      listener.listen(path, () => {
        listening = true;
        try {
          NodeFS.chmodSync(path, SOCKET_MODE);
        } catch (cause) {
          listener.close();
          return resume(Effect.fail(new EndpointSocketListenError({ path, cause })));
        }
        resume(Effect.succeed(listener));
      });
    }),
    // Handed-over connections belong to the HTTP server, which closes them; don't wait for them here.
    (listener) => Effect.sync(() => listener.close()),
  );
  yield* Effect.logInfo("Serving HTTP on the endpoint socket", { path });
});
