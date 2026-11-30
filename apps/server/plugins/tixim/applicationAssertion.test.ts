import fixtureVector from "./applicationAssertion.fixture.json" with { type: "json" };
import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Signature from "effect/crypto/Signature";
import {
  verifyBootstrap,
  type BootstrapClaims,
  type BootstrapTrust,
} from "./applicationAssertion.ts";

const fixture = Effect.gen(function* () {
  const signature = yield* Signature.Signature;
  const key = yield* Signature.privateKey(Signature.ed25519, new Uint8Array(32).fill(7));
  const publicKey = yield* signature.publicKeyOf(key);
  const endpoint = {
    daemon: "daemon",
    owner: { kind: "workflow" as const, run: "wf-one", view: "server" },
    endpoint: "http",
  };
  const claims: BootstrapClaims = {
    version: 1,
    operation: "bootstrap",
    application: "t3-code",
    endpoint,
    grant: "grant",
    caller: { uid: 10001, package: "com.t3tools.app", signingCertificates: ["a".repeat(64)] },
    access: "approval-required",
    nonce: "nonce",
    issuedAt: 100,
    expiresAt: 160,
  };
  const trust: BootstrapTrust = {
    endpoint,
    issuerPublicKey: Buffer.from(yield* Signature.toBytes(publicKey)).toString("hex"),
  };
  const issue = Effect.fn("ApplicationAssertionTest.issue")(function* (value: unknown = claims) {
    const payload = Buffer.from(JSON.stringify(value));
    const bytes = yield* signature.sign(
      key,
      Buffer.concat([Buffer.from("tixim/application-bootstrap/v1\0"), payload]),
    );
    return `${payload.toString("base64url")}.${Buffer.from(bytes).toString("base64url")}`;
  });
  return { claims, trust, issue };
});

it.effect("accepts only the pinned issuer and exact audience", () =>
  Effect.gen(function* () {
    const { claims, trust, issue } = yield* fixture;
    const assertion = yield* issue();
    expect(yield* verifyBootstrap(assertion, trust, 159)).toEqual(claims);
    for (const other of [
      { ...trust, issuerPublicKey: "ab".repeat(32) },
      { ...trust, endpoint: { ...trust.endpoint, endpoint: "admin" } },
    ]) {
      expect((yield* verifyBootstrap(assertion, other, 100).pipe(Effect.result))._tag).toBe(
        "Failure",
      );
    }
  }).pipe(Effect.provide(NodeCrypto.layer)),
);

it.effect("rejects expiry, future issuance, wrong operations and unknown claims", () =>
  Effect.gen(function* () {
    const { claims, trust, issue } = yield* fixture;
    const assertion = yield* issue();
    for (const time of [99, 160])
      expect((yield* verifyBootstrap(assertion, trust, time).pipe(Effect.result))._tag).toBe(
        "Failure",
      );
    for (const value of [
      { ...claims, expiresAt: 161 },
      { ...claims, admin: true },
      { ...claims, operation: "revoke" },
      { ...claims, application: "other" },
    ]) {
      expect(
        (yield* verifyBootstrap(yield* issue(value), trust, 100).pipe(Effect.result))._tag,
      ).toBe("Failure");
    }
  }).pipe(Effect.provide(NodeCrypto.layer)),
);

it.effect("rejects missing or duplicate signers and tampered payloads", () =>
  Effect.gen(function* () {
    const { claims, trust, issue } = yield* fixture;
    for (const signers of [[], ["a".repeat(64), "a".repeat(64)]]) {
      const assertion = yield* issue({
        ...claims,
        caller: { ...claims.caller, signingCertificates: signers },
      });
      expect((yield* verifyBootstrap(assertion, trust, 100).pipe(Effect.result))._tag).toBe(
        "Failure",
      );
    }
    const assertion = yield* issue();
    const altered = Buffer.from(JSON.stringify({ ...claims, access: "full-access" })).toString(
      "base64url",
    );
    expect(
      (yield* verifyBootstrap(`${altered}.${assertion.split(".")[1]}`, trust, 100).pipe(
        Effect.result,
      ))._tag,
    ).toBe("Failure");
  }).pipe(Effect.provide(NodeCrypto.layer)),
);

it.effect("verifies the shared Rust-compatible signature fixture", () =>
  Effect.gen(function* () {
    const { trust } = yield* fixture;
    expect(trust.issuerPublicKey).toBe(fixtureVector.issuerPublicKey);
    expect(yield* verifyBootstrap(fixtureVector.assertion, trust, 100)).toEqual(
      fixtureVector.claims,
    );
  }).pipe(Effect.provide(NodeCrypto.layer)),
);
