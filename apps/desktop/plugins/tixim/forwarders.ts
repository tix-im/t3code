import type { DesktopTiximEndpointForwarder, DesktopTiximEndpointRef } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const FORWARDER_READY_TIMEOUT = "30 seconds";
const MAX_STDERR_LENGTH = 4_000;

export class TiximForwarderError extends Schema.TaggedError<TiximForwarderError>()(
  "TiximForwarderError",
  { target: Schema.String, detail: Schema.String },
) {
  override get message(): string {
    return `tix endpoint forward ${this.target} failed: ${this.detail}`;
  }
}

const ForwarderReadyLine = Schema.Struct({
  listen: Schema.String,
  endpoint_id: Schema.String,
});
const decodeReadyLine = Schema.decodeUnknownOption(Schema.fromJsonString(ForwarderReadyLine));

/** Reads the line `tix endpoint forward --json` prints once it listens. */
export function parseForwarderReadyLine(line: string): DesktopTiximEndpointForwarder | null {
  const ready = Option.getOrNull(decodeReadyLine(line.trim()));
  if (ready === null) return null;
  const port = /^127\.0\.0\.1:(\d{1,5})$/u.exec(ready.listen)?.[1];
  if (port === undefined) return null;
  return {
    httpBaseUrl: `http://127.0.0.1:${port}`,
    wsBaseUrl: `ws://127.0.0.1:${port}`,
    endpointId: ready.endpoint_id,
  };
}

function forwarderArgs(endpoint: DesktopTiximEndpointRef): ReadonlyArray<string> {
  return [
    ...(endpoint.context ? ["--context", endpoint.context] : []),
    "endpoint",
    "forward",
    endpoint.target,
    "--listen",
    "127.0.0.1:0",
    "--json",
  ];
}

interface RunningForwarder {
  readonly scope: Scope.Closeable;
  readonly address: DesktopTiximEndpointForwarder;
  readonly isRunning: Effect.Effect<boolean>;
}

const forwarderKey = (endpoint: DesktopTiximEndpointRef) =>
  JSON.stringify([endpoint.context, endpoint.target]);

/**
 * One forwarder per endpoint, reused while it runs and started again when it
 * has exited. Each forwarder lives in its own scope, so stopping it kills only
 * the process this supervisor spawned.
 */
export const makeForwarderSupervisor = Effect.fn("desktop.tixim.forwarders.make")(function* (
  resolveCommand: () => string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const forwarders = new Map<string, RunningForwarder>();
  const lock = yield* Semaphore.make(1);

  const start = Effect.fn("desktop.tixim.forwarders.start")(function* (
    endpoint: DesktopTiximEndpointRef,
  ) {
    const command = resolveCommand();
    const scope = yield* Scope.make();
    const ready = yield* Deferred.make<DesktopTiximEndpointForwarder, TiximForwarderError>();
    const stderr = yield* Ref.make("");
    const fail = (detail: string) =>
      Deferred.fail(ready, new TiximForwarderError({ target: endpoint.target, detail }));
    const started = Effect.gen(function* () {
      const child = yield* spawner
        .spawn(
          ChildProcess.make(command, [...forwarderArgs(endpoint)], { forceKillAfter: "2 seconds" }),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new TiximForwarderError({
                target: endpoint.target,
                detail:
                  cause.reason._tag === "NotFound"
                    ? `[tix_not_found] tix CLI not found (${command}). Install tix or set T3_TIX_BIN.`
                    : cause.message,
              }),
          ),
        );
      yield* Effect.addFinalizer(() =>
        child.kill({ killSignal: "SIGTERM", forceKillAfter: "2 seconds" }).pipe(Effect.ignore),
      );
      const stderrDrained = yield* child.stderr.pipe(
        Stream.decodeText(),
        Stream.runForEach((chunk) =>
          Ref.update(stderr, (text) => (text + chunk).slice(-MAX_STDERR_LENGTH)),
        ),
        Effect.ignore,
        Effect.forkScoped,
      );
      yield* child.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runForEach((line) => {
          const address = parseForwarderReadyLine(line);
          return address === null ? Effect.void : Deferred.succeed(ready, address);
        }),
        Effect.ignore,
        Effect.forkScoped,
      );
      yield* child.exitCode.pipe(
        Effect.exit,
        Effect.flatMap((exit) =>
          Effect.gen(function* () {
            yield* Fiber.await(stderrDrained);
            const output = (yield* Ref.get(stderr)).trim();
            const code = Exit.isSuccess(exit) ? `exit ${exit.value}` : "exited";
            yield* fail(output ? `${code}: ${output}` : code);
          }),
        ),
        Effect.forkScoped,
      );
      return child.isRunning.pipe(Effect.orElseSucceed(() => false));
    }).pipe(Scope.provide(scope));

    const isRunning = yield* started.pipe(
      Effect.tap(() => Deferred.await(ready)),
      Effect.timeoutOption(FORWARDER_READY_TIMEOUT),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new TiximForwarderError({
                target: endpoint.target,
                detail: `did not report a listening address within ${FORWARDER_READY_TIMEOUT}.`,
              }),
            ),
          onSome: Effect.succeed,
        }),
      ),
      Effect.onError(() => Scope.close(scope, Exit.void)),
    );
    const address = yield* Deferred.await(ready);
    return { scope, address, isRunning } satisfies RunningForwarder;
  });

  const stopLocked = (key: string) =>
    Effect.suspend(() => {
      const running = forwarders.get(key);
      if (running === undefined) return Effect.void;
      forwarders.delete(key);
      return Scope.close(running.scope, Exit.void);
    });

  const ensure = (endpoint: DesktopTiximEndpointRef) =>
    lock.withPermit(
      Effect.gen(function* () {
        const key = forwarderKey(endpoint);
        const running = forwarders.get(key);
        if (running !== undefined && (yield* running.isRunning)) return running.address;
        yield* stopLocked(key);
        const next = yield* start(endpoint);
        forwarders.set(key, next);
        return next.address;
      }),
    );

  const stop = (endpoint: DesktopTiximEndpointRef) =>
    lock.withPermit(stopLocked(forwarderKey(endpoint)));

  const stopAll = lock.withPermit(
    Effect.suspend(() => Effect.forEach([...forwarders.keys()], stopLocked, { discard: true })),
  );

  return { ensure, stop, stopAll };
});

export type ForwarderSupervisor = Effect.Success<ReturnType<typeof makeForwarderSupervisor>>;
