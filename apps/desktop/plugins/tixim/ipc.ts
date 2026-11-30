import {
  DesktopTiximEndpoint,
  DesktopTiximEndpointForwarder,
  DesktopTiximEndpointRef,
  DesktopTiximEndpointSession,
  DesktopTiximEndpointSessionInput,
  DesktopTiximProjectSchema,
  TIXIM_T3_ENDPOINT_ALPN,
  TiximContext,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as IpcChannels from "./channels.ts";
import type { ForwarderSupervisor } from "./forwarders.ts";
import { DesktopIpc } from "../../src/plugins/host.ts";

const TIX_COMMAND_TIMEOUT = "15 seconds";
const MAX_TIX_ERROR_OUTPUT_LENGTH = 4_000;

export class DesktopTiximCliNotFoundError extends Schema.TaggedError<DesktopTiximCliNotFoundError>()(
  "DesktopTiximCliNotFoundError",
  { command: Schema.String },
) {
  // The web client matches "[tix_not_found]" to explain how to install the CLI.
  override get message(): string {
    return `[tix_not_found] tix CLI not found (${this.command}). Install tix or set T3_TIX_BIN.`;
  }
}

export class DesktopTiximCommandError extends Schema.TaggedError<DesktopTiximCommandError>()(
  "DesktopTiximCommandError",
  {
    args: Schema.Array(Schema.String),
    detail: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    return `tix ${this.args.join(" ")} failed: ${this.detail}`;
  }
}

export const resolveTixCommand = (): string => process.env.T3_TIX_BIN?.trim() || "tix";

const collectOutput = <E>(stream: Stream.Stream<Uint8Array, E>): Effect.Effect<string, E> =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (acc, chunk) => acc + chunk,
    ),
  );

const runTixCommand = Effect.fn("desktop.tixim.runCommand")(function* (
  args: ReadonlyArray<string>,
  env?: Record<string, string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const command = resolveTixCommand();
  const result = yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(command, [...args], {
          stdin: "ignore",
          ...(env === undefined ? {} : { env, extendEnv: true }),
          // Releasing a timed-out command otherwise waits on SIGTERM indefinitely.
          forceKillAfter: "1 second",
        }),
      );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [collectOutput(child.stdout), collectOutput(child.stderr), child.exitCode],
        { concurrency: "unbounded" },
      );
      return { stdout, stderr, exitCode: Number(exitCode) };
    }),
  ).pipe(
    Effect.timeoutOption(TIX_COMMAND_TIMEOUT),
    Effect.mapError((cause) =>
      cause.reason._tag === "NotFound"
        ? new DesktopTiximCliNotFoundError({ command })
        : new DesktopTiximCommandError({ args, detail: cause.message, cause }),
    ),
  );

  if (Option.isNone(result)) {
    return yield* new DesktopTiximCommandError({
      args,
      detail: `timed out after ${TIX_COMMAND_TIMEOUT}.`,
    });
  }
  const { stdout, stderr, exitCode } = result.value;
  if (exitCode !== 0) {
    const output = stderr.trim() || stdout.trim();
    return yield* new DesktopTiximCommandError({
      args,
      detail: `exit ${exitCode}${output ? `: ${output.slice(0, MAX_TIX_ERROR_OUTPUT_LENGTH)}` : ""}`,
    });
  }
  return stdout;
});

const decodeTiximProjects = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Array(DesktopTiximProjectSchema)),
);

export const discoverTiximProjects = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.DISCOVER_TIXIM_PROJECTS_CHANNEL,
  payload: Schema.Void,
  result: Schema.Array(DesktopTiximProjectSchema),
  handler: Effect.fn("desktop.ipc.tiximEnvironment.discoverProjects")(function* () {
    const args = ["ssh", "hosts", "--json"];
    const stdout = yield* runTixCommand(args);
    return yield* decodeTiximProjects(stdout).pipe(
      Effect.mapError(
        (cause) => new DesktopTiximCommandError({ args, detail: "unexpected output.", cause }),
      ),
    );
  }),
});

export const installTiximSshConfig = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.INSTALL_TIXIM_SSH_CONFIG_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.tiximEnvironment.installSshConfig")(function* () {
    const environment = yield* HostProcess.Environment;
    yield* runTixCommand([
      "ssh",
      "config",
      "--write",
      "--workflow",
      environment.T3_TIXIM_WORKFLOW?.trim() || "catalog:t3-code/t3-desktop",
    ]);
  }),
});

// An unreachable daemon fails a listing at once instead of tix's restart grace wait.
const LISTING_ENV = { TIX_WAIT_FOR_DAEMON: "0" };
const contextArgs = (context: string) => (context ? ["--context", context] : []);

const TixContextRow = Schema.Struct({
  name: Schema.String,
  url: Schema.optional(Schema.String),
  status: Schema.optional(Schema.String),
  current: Schema.optional(Schema.String),
});
const decodeContextRows = Schema.decodeEffect(Schema.fromJsonString(Schema.Array(TixContextRow)));

export const listTiximContexts = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.LIST_TIXIM_CONTEXTS_CHANNEL,
  payload: Schema.Void,
  result: Schema.Array(TiximContext),
  handler: Effect.fn("desktop.ipc.tiximEndpoint.listContexts")(function* () {
    const args = ["-o", "json", "context", "list"];
    const rows = yield* runTixCommand(args, LISTING_ENV).pipe(
      Effect.flatMap(decodeContextRows),
      Effect.mapError((cause) =>
        cause._tag === "SchemaError"
          ? new DesktopTiximCommandError({ args, detail: "unexpected output.", cause })
          : cause,
      ),
    );
    const current = rows.find((row) => row.current === "*");
    return [
      {
        name: "",
        label: current ? `Default (${current.name})` : "Default",
        url: current?.url ?? "",
        status: current?.status ?? "",
        current: true,
      },
      ...rows.map((row) => ({
        name: row.name,
        label: row.name,
        url: row.url ?? "",
        status: row.status ?? "",
        current: false,
      })),
    ];
  }),
});

const TixEndpointRow = Schema.Struct({
  instance_id: Schema.String,
  name: Schema.String,
  alpns: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
  bound: Schema.Union([Schema.Boolean, Schema.String]),
  streams: Schema.optional(Schema.String),
});
const decodeEndpointRows = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(TixEndpointRow)),
);

/** The T3 endpoints in `tix -o json endpoint ls` output, or null when it is not that output. */
export function tiximEndpointsFromList(stdout: string): ReadonlyArray<DesktopTiximEndpoint> | null {
  const rows = Option.getOrNull(decodeEndpointRows(stdout));
  if (rows === null) return null;
  return rows.flatMap((row) => {
    const alpns = typeof row.alpns === "string" ? row.alpns.split(",") : row.alpns;
    if (!alpns.some((alpn) => alpn.trim() === TIXIM_T3_ENDPOINT_ALPN)) return [];
    // instance_id is `namespace/name/instance`; forward takes `<service>/<instance>/<endpoint>`.
    const parts = row.instance_id.split("/");
    const instance = parts.length > 1 ? (parts.pop() ?? "") : "";
    return [
      {
        target: `${row.instance_id}/${row.name}`,
        service: parts.join("/"),
        instance,
        name: row.name,
        bound: row.bound === true || row.bound === "true",
        activeStreams: row.streams ?? "",
      },
    ];
  });
}

export const listTiximEndpoints = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.LIST_TIXIM_ENDPOINTS_CHANNEL,
  payload: Schema.Struct({ context: Schema.String }),
  result: Schema.Array(DesktopTiximEndpoint),
  handler: Effect.fn("desktop.ipc.tiximEndpoint.list")(function* ({ context }) {
    const args = [...contextArgs(context), "-o", "json", "endpoint", "ls"];
    const endpoints = tiximEndpointsFromList(yield* runTixCommand(args, LISTING_ENV));
    if (endpoints === null) {
      return yield* new DesktopTiximCommandError({ args, detail: "unexpected output." });
    }
    return endpoints;
  }),
});

const DeviceIdOutput = Schema.Struct({ device_id: Schema.String });
const decodeDeviceId = Schema.decodeUnknownOption(Schema.fromJsonString(DeviceIdOutput));

export const getTiximDeviceId = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_TIXIM_DEVICE_ID_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.tiximEndpoint.deviceId")(function* () {
    // Older CLIs name it `peer id`.
    for (const args of [
      ["device", "id", "--json"],
      ["peer", "id", "--json"],
    ]) {
      const stdout = yield* runTixCommand(args).pipe(Effect.option);
      const deviceId = Option.flatMap(stdout, (output) => decodeDeviceId(output.trim()));
      if (Option.isSome(deviceId)) return deviceId.value.device_id;
    }
    return null;
  }),
});

export const ensureTiximEndpointForwarder = (forwarders: ForwarderSupervisor) =>
  DesktopIpc.makeIpcMethod({
    channel: IpcChannels.ENSURE_TIXIM_ENDPOINT_FORWARDER_CHANNEL,
    payload: DesktopTiximEndpointRef,
    result: DesktopTiximEndpointForwarder,
    handler: forwarders.ensure,
  });

export const stopTiximEndpointForwarder = (forwarders: ForwarderSupervisor) =>
  DesktopIpc.makeIpcMethod({
    channel: IpcChannels.STOP_TIXIM_ENDPOINT_FORWARDER_CHANNEL,
    payload: DesktopTiximEndpointRef,
    result: Schema.Void,
    handler: forwarders.stop,
  });

export class TiximEndpointSessionError extends Schema.TaggedError<TiximEndpointSessionError>()(
  "TiximEndpointSessionError",
  { code: Schema.String, detail: Schema.String },
) {
  // The web client matches the bracketed code to explain the failure.
  override get message(): string {
    return `[${this.code}] ${this.detail}`;
  }
}

const decodeSession = Schema.decodeUnknownOption(DesktopTiximEndpointSession);
const encodeSessionRequest = Schema.encodeSync(
  Schema.fromJsonString(Schema.Struct({ kind: Schema.Literal("bearer"), label: Schema.String })),
);

/** Mints from the main process: the server's mint route serves no CORS for the renderer. */
export const mintEndpointSession = Effect.fn("desktop.tixim.mintEndpointSession")(function* (
  input: DesktopTiximEndpointSessionInput,
  fetchFn: typeof fetch = fetch,
) {
  const url = new URL("/api/auth/tixim-peer/session", input.httpBaseUrl);
  const body = encodeSessionRequest({ kind: "bearer", label: input.label });
  const response = yield* Effect.tryPromise({
    try: (signal) =>
      fetchFn(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal,
      }),
    // The forwarder accepts locally and then resets when the endpoint refuses this device.
    catch: (cause) =>
      new TiximEndpointSessionError({
        code: "tixim_unreachable",
        detail: cause instanceof Error ? cause.message : String(cause),
      }),
  });
  if (response.status === 404) {
    return yield* new TiximEndpointSessionError({
      code: "tixim_mint_unsupported",
      detail: "This T3 server does not issue Tixim endpoint sessions.",
    });
  }
  if (response.status === 403) {
    return yield* new TiximEndpointSessionError({
      code: "tixim_peer_rejected",
      detail: "The endpoint refused this device.",
    });
  }
  const answer = yield* Effect.tryPromise({
    try: () => response.json() as Promise<unknown>,
    catch: () => undefined,
  }).pipe(Effect.option);
  const session = Option.flatMap(answer, decodeSession);
  if (!response.ok || Option.isNone(session)) {
    return yield* new TiximEndpointSessionError({
      code: "tixim_mint_failed",
      detail: `The T3 server answered ${response.status} without a session.`,
    });
  }
  return session.value;
});

export const mintTiximEndpointSession = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.MINT_TIXIM_ENDPOINT_SESSION_CHANNEL,
  payload: DesktopTiximEndpointSessionInput,
  result: DesktopTiximEndpointSession,
  handler: (input) => mintEndpointSession(input),
});
