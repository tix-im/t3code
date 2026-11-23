import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { mintEndpointSession, tiximEndpointsFromList } from "./ipc.ts";

describe("tixim endpoint IPC", () => {
  it("lists only T3 endpoints from `tix -o json endpoint ls`", () => {
    const stdout = JSON.stringify([
      {
        instance_id: "default/t3/main",
        name: "http",
        mode: "proxy",
        alpns: "t3code/http/1,h2",
        bound: "true",
        node_id: "b".repeat(64),
        streams: "1/4",
      },
      {
        instance_id: "default/gitea/main",
        name: "ssh",
        mode: "proxy",
        alpns: "tix/ssh/1",
        bound: "true",
        node_id: "-",
        streams: "0/0",
      },
      {
        instance_id: "team/t3/dev",
        name: "web",
        alpns: ["t3code/http/1"],
        bound: false,
        relay_urls: ["https://relay.example.test"],
      },
    ]);

    assert.deepEqual(tiximEndpointsFromList(stdout), [
      {
        target: "default/t3/main/http",
        service: "default/t3",
        instance: "main",
        name: "http",
        bound: true,
        activeStreams: "1/4",
      },
      {
        target: "team/t3/dev/web",
        service: "team/t3",
        instance: "dev",
        name: "web",
        bound: false,
        activeStreams: "",
      },
    ]);
    assert.isNull(tiximEndpointsFromList("INSTANCE  NAME\n"));
  });

  it.effect.each([
    [200, { peerId: "p", sessionToken: "token", expiresAt: "2026-12-01T00:00:00Z" }, null],
    [404, {}, "[tixim_mint_unsupported]"],
    [403, {}, "[tixim_peer_rejected]"],
    [500, { error: "boom" }, "[tixim_mint_failed]"],
  ] as const)("maps a %i mint answer", ([status, body, code]) =>
    Effect.gen(function* () {
      const requests: Array<{ url: string; body: string }> = [];
      const fetchFn = ((url: URL, init: RequestInit) => {
        requests.push({ url: String(url), body: String(init.body) });
        return Promise.resolve(Response.json(body, { status }));
      }) as unknown as typeof fetch;
      const result = yield* mintEndpointSession(
        { httpBaseUrl: "http://127.0.0.1:4100", label: "Desktop" },
        fetchFn,
      ).pipe(Effect.result);

      assert.deepEqual(requests, [
        {
          url: "http://127.0.0.1:4100/api/auth/tixim-peer/session",
          body: '{"kind":"bearer","label":"Desktop"}',
        },
      ]);
      if (result._tag === "Success") assert.deepEqual(result.success, body as never);
      else assert.include(result.failure.message, code ?? "unexpected failure");
      assert.equal(result._tag, code === null ? "Success" : "Failure");
    }),
  );

  it.effect("treats a reset forwarder stream as unreachable", () =>
    Effect.gen(function* () {
      const error = yield* mintEndpointSession(
        { httpBaseUrl: "http://127.0.0.1:4100", label: "Desktop" },
        (() => Promise.reject(new TypeError("socket hang up"))) as unknown as typeof fetch,
      ).pipe(Effect.flip);
      assert.equal(error.message, "[tixim_unreachable] socket hang up");
    }),
  );
});
