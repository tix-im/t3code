import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";

import { makeForwarderSupervisor, parseForwarderReadyLine } from "./forwarders.ts";

const ENDPOINT = { context: "lab", target: "default/t3/main/http" };

interface FakeForwarder {
  readonly args: ReadonlyArray<string>;
  readonly exit: Deferred.Deferred<ChildProcessSpawner.ExitCode>;
  killed: boolean;
}

const encode = (text: string) => new TextEncoder().encode(text);

/** Spawn n prints `outputs[n]` and runs until killed, `exit` completes, or it has an `exitCode`. */
const makeFakeSpawner = (
  outputs: ReadonlyArray<{ stdout: string; stderr?: string; exitCode?: number }>,
) =>
  Effect.sync(() => {
    const spawned: Array<FakeForwarder> = [];
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        const output = outputs[spawned.length] ?? { stdout: "" };
        const exit = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
        if (output.exitCode !== undefined) {
          yield* Deferred.succeed(exit, ChildProcessSpawner.ExitCode(output.exitCode));
        }
        const forwarder: FakeForwarder = {
          args: command._tag === "StandardCommand" ? command.args.map(String) : [],
          exit,
          killed: false,
        };
        spawned.push(forwarder);
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1000 + spawned.length),
          stdout: Stream.make(encode(output.stdout)),
          stderr: Stream.make(encode(output.stderr ?? "")),
          all: Stream.empty,
          exitCode: Deferred.await(exit),
          isRunning: Deferred.isDone(exit).pipe(Effect.map((done) => !done)),
          kill: () =>
            Effect.sync(() => {
              forwarder.killed = true;
            }).pipe(Effect.andThen(Deferred.succeed(exit, ChildProcessSpawner.ExitCode(143)))),
          stdin: Sink.drain,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
          unref: Effect.succeed(Effect.void),
        });
      }),
    );
    return { spawned, spawner };
  });

const ready = (port: number) =>
  `{"listen":"127.0.0.1:${port}","endpoint_id":"${"a".repeat(64)}","alpn":"t3code/http/1"}\n`;

describe("tixim endpoint forwarders", () => {
  it("reads the listening address from the forwarder's JSON line", () => {
    assert.deepEqual(parseForwarderReadyLine(ready(41234)), {
      httpBaseUrl: "http://127.0.0.1:41234",
      wsBaseUrl: "ws://127.0.0.1:41234",
      endpointId: "a".repeat(64),
    });
    assert.isNull(parseForwarderReadyLine("connecting to daemon…"));
    assert.isNull(parseForwarderReadyLine('{"listen":"0.0.0.0:1","endpoint_id":"x"}'));
  });

  it.effect("reuses a running forwarder and starts a new one after it exits", () =>
    Effect.gen(function* () {
      const { spawned, spawner } = yield* makeFakeSpawner([
        { stdout: `starting\n${ready(4001)}` },
        { stdout: ready(4002) },
      ]);
      const forwarders = yield* makeForwarderSupervisor(() => "tix").pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );

      const first = yield* forwarders.ensure(ENDPOINT);
      const reused = yield* forwarders.ensure(ENDPOINT);
      assert.equal(spawned.length, 1);
      assert.deepEqual(spawned[0]!.args, [
        "--context",
        "lab",
        "endpoint",
        "forward",
        "default/t3/main/http",
        "--listen",
        "127.0.0.1:0",
        "--json",
      ]);
      assert.equal(first.httpBaseUrl, "http://127.0.0.1:4001");
      assert.deepEqual(reused, first);

      yield* Deferred.succeed(spawned[0]!.exit, ChildProcessSpawner.ExitCode(1));
      const restarted = yield* forwarders.ensure(ENDPOINT);
      assert.equal(spawned.length, 2);
      assert.equal(restarted.wsBaseUrl, "ws://127.0.0.1:4002");
    }),
  );

  it.effect("stops only the forwarders it spawned", () =>
    Effect.gen(function* () {
      const other = { context: "", target: "default/t3/other/http" };
      const { spawned, spawner } = yield* makeFakeSpawner([
        { stdout: ready(4001) },
        { stdout: ready(4002) },
        { stdout: ready(4003) },
      ]);
      const forwarders = yield* makeForwarderSupervisor(() => "tix").pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      yield* forwarders.ensure(ENDPOINT);
      yield* forwarders.ensure(other);

      yield* forwarders.stop(ENDPOINT);
      assert.deepEqual(
        spawned.map((forwarder) => forwarder.killed),
        [true, false],
      );
      assert.equal((yield* forwarders.ensure(ENDPOINT)).httpBaseUrl, "http://127.0.0.1:4003");

      yield* forwarders.stopAll;
      assert.isTrue(spawned.every((forwarder) => forwarder.killed));
    }),
  );

  it.effect("reports the forwarder's error when it exits before listening", () =>
    Effect.gen(function* () {
      const { spawner } = yield* makeFakeSpawner([
        { stdout: "", stderr: "error: unknown endpoint default/t3/main/http\n", exitCode: 2 },
      ]);
      const forwarders = yield* makeForwarderSupervisor(() => "tix").pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      const error = yield* forwarders.ensure(ENDPOINT).pipe(Effect.flip);
      assert.equal(
        error.message,
        "tix endpoint forward default/t3/main/http failed: exit 2: error: unknown endpoint default/t3/main/http",
      );
    }),
  );
});
