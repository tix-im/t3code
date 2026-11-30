import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { makeTiximEndpointGateway } from "./endpointGateway";

const OPTIONS = { context: "lab", target: "default/t3/main/http" };
const CLIENT = { label: "Workstation" };
const ipcError = (name: string, message: string) =>
  new Error(`Error invoking remote method 'desktop:x': ${name}: ${message}`);

function makeBridge(overrides: { mint?: () => Promise<never> } = {}) {
  const calls: Array<string> = [];
  const bridge = {
    ensureTiximEndpointForwarder: async (endpoint: typeof OPTIONS) => {
      calls.push(`ensure ${endpoint.context} ${endpoint.target}`);
      return {
        httpBaseUrl: "http://127.0.0.1:4100",
        wsBaseUrl: "ws://127.0.0.1:4100",
        endpointId: "e",
      };
    },
    stopTiximEndpointForwarder: async (endpoint: typeof OPTIONS) => {
      calls.push(`stop ${endpoint.target}`);
    },
    mintTiximEndpointSession:
      overrides.mint ??
      (async (input: { httpBaseUrl: string; label: string }) => {
        calls.push(`mint ${input.httpBaseUrl} ${input.label}`);
        return { peerId: "p", sessionToken: "minted", expiresAt: "2026-12-01T00:00:00Z" };
      }),
    getTiximDeviceId: async () => "d".repeat(64),
  };
  return { bridge, calls };
}

describe("tixim endpoint gateway", () => {
  it.effect("starts the forwarder on each connect and mints only without a saved token", () =>
    Effect.gen(function* () {
      const { bridge, calls } = makeBridge();
      const gateway = makeTiximEndpointGateway(() => bridge);
      const fresh = yield* gateway.prepare({
        pluginId: "tixim",
        options: OPTIONS,
        clientMetadata: CLIENT,
      });
      const reused = yield* gateway.prepare({
        pluginId: "tixim",
        options: OPTIONS,
        clientMetadata: CLIENT,
        bearerToken: "saved",
      });
      yield* gateway.disconnect({ pluginId: "tixim", options: OPTIONS });

      expect(fresh).toEqual({
        httpBaseUrl: "http://127.0.0.1:4100",
        wsBaseUrl: "ws://127.0.0.1:4100",
        bearerToken: "minted",
      });
      expect(reused.bearerToken).toBe("saved");
      expect(calls).toEqual([
        "ensure lab default/t3/main/http",
        "mint http://127.0.0.1:4100 Workstation",
        "ensure lab default/t3/main/http",
        "stop default/t3/main/http",
      ]);
    }),
  );

  it.effect.each([
    ["[tixim_peer_rejected] The endpoint refused this device.", "permission", true],
    ["[tixim_unreachable] socket hang up", "remote-unavailable", true],
    ["[tixim_mint_unsupported] no route", "unsupported", false],
  ] as const)("explains a refused session (%s)", ([message, reason, namesDevice]) =>
    Effect.gen(function* () {
      const { bridge } = makeBridge({
        mint: () => Promise.reject(ipcError("TiximEndpointSessionError", message)),
      });
      const error = yield* makeTiximEndpointGateway(() => bridge)
        .prepare({ pluginId: "tixim", options: OPTIONS, clientMetadata: CLIENT })
        .pipe(Effect.flip);

      expect(error.reason).toBe(reason);
      expect(
        error.message.includes(`tix endpoint peer add default/t3/main/http ${"d".repeat(64)}`),
      ).toBe(namesDevice);
    }),
  );

  it.effect("explains how a browser reaches an endpoint without the desktop app", () =>
    Effect.gen(function* () {
      const error = yield* makeTiximEndpointGateway(() => undefined)
        .prepare({ pluginId: "tixim", options: OPTIONS, clientMetadata: CLIENT })
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "ConnectionBlockedError", reason: "unsupported" });
      expect(error.message).toContain(
        "tix endpoint forward default/t3/main/http --listen 127.0.0.1:0",
      );
    }),
  );
});
