import * as Effect from "effect/Effect";
import * as Signature from "effect/crypto/Signature";
import * as Schema from "effect/Schema";

const Identifier = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_.-]{1,256}$/));
const Certificate = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const Owner = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("service"),
    namespace: Identifier,
    service: Identifier,
    instance: Identifier,
  }),
  Schema.Struct({ kind: Schema.Literal("workflow"), run: Identifier, view: Identifier }),
]);
export const ApplicationEndpoint = Schema.Struct({
  daemon: Identifier,
  owner: Owner,
  endpoint: Identifier,
});
const Claims = Schema.Struct({
  version: Schema.Literal(1),
  operation: Schema.Literals(["bootstrap", "revoke"]),
  application: Identifier,
  endpoint: ApplicationEndpoint,
  grant: Identifier,
  caller: Schema.Struct({
    uid: Schema.Number,
    package: Identifier,
    signingCertificates: Schema.Array(Certificate),
  }),
  access: Schema.Literals(["read-only", "approval-required", "full-access"]),
  nonce: Identifier,
  issuedAt: Schema.Number,
  expiresAt: Schema.Number,
});
const decodeClaims = Schema.decodeUnknownSync(Claims);
export type BootstrapClaims = typeof Claims.Type;
export interface BootstrapTrust {
  readonly issuerPublicKey: string;
  readonly endpoint: typeof ApplicationEndpoint.Type;
}

const DOMAIN = Buffer.from("tixim/application-bootstrap/v1\0");

function decodeBase64Url(value: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid bootstrap assertion");
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) throw new Error("Invalid bootstrap assertion");
  return bytes;
}

function sameEndpoint(
  left: typeof ApplicationEndpoint.Type,
  right: typeof ApplicationEndpoint.Type,
): boolean {
  if (
    left.daemon !== right.daemon ||
    left.endpoint !== right.endpoint ||
    left.owner.kind !== right.owner.kind
  )
    return false;
  if (left.owner.kind === "service" && right.owner.kind === "service") {
    return (
      left.owner.namespace === right.owner.namespace &&
      left.owner.service === right.owner.service &&
      left.owner.instance === right.owner.instance
    );
  }
  return (
    left.owner.kind === "workflow" &&
    right.owner.kind === "workflow" &&
    left.owner.run === right.owner.run &&
    left.owner.view === right.owner.view
  );
}

/** Redemption must consume the verified nonce before issuing a session. */
function decodeAssertion(
  assertion: string,
  trust: BootstrapTrust,
  nowSeconds: number,
  operation: "bootstrap" | "revoke" = "bootstrap",
) {
  if (assertion.length > 16 * 1024 || !/^[0-9a-f]{64}$/.test(trust.issuerPublicKey))
    throw new Error("Invalid bootstrap assertion");
  const parts = assertion.split(".");
  if (parts.length !== 2) throw new Error("Invalid bootstrap assertion");
  const payload = decodeBase64Url(parts[0]!);
  const signature = decodeBase64Url(parts[1]!);
  const claims = decodeClaims(JSON.parse(payload.toString("utf8")), {
    onExcessProperty: "error",
  });
  if (
    !Number.isSafeInteger(nowSeconds) ||
    !Number.isSafeInteger(claims.issuedAt) ||
    !Number.isSafeInteger(claims.expiresAt) ||
    claims.expiresAt - claims.issuedAt < 1 ||
    claims.expiresAt - claims.issuedAt > 60 ||
    nowSeconds < claims.issuedAt ||
    nowSeconds >= claims.expiresAt
  )
    throw new Error("Expired bootstrap assertion");
  if (
    !Number.isInteger(claims.caller.uid) ||
    claims.caller.uid < 0 ||
    claims.caller.uid > 0xffffffff ||
    claims.caller.signingCertificates.length < 1 ||
    claims.caller.signingCertificates.length > 8 ||
    claims.caller.signingCertificates.some(
      (certificate, i, certificates) => i > 0 && certificates[i - 1]! >= certificate,
    )
  )
    throw new Error("Invalid bootstrap caller");
  if (
    claims.operation !== operation ||
    claims.application !== "t3-code" ||
    !sameEndpoint(claims.endpoint, trust.endpoint)
  )
    throw new Error("Wrong bootstrap audience");
  return { claims, payload, signature };
}

class InvalidAssertion extends Schema.TaggedError<
  InvalidAssertion,
  { readonly brand: unique symbol }
>()("InvalidAssertion", {}) {}

export const verifyBootstrap = Effect.fn("TiximApplicationAssertion.verify")(function* (
  assertion: string,
  trust: BootstrapTrust,
  nowSeconds: number,
  operation: "bootstrap" | "revoke" = "bootstrap",
) {
  const decoded = yield* Effect.try({
    try: () => decodeAssertion(assertion, trust, nowSeconds, operation),
    catch: () => new InvalidAssertion(),
  });
  const signature = yield* Signature.Signature;
  const key = yield* Signature.publicKey(
    Signature.ed25519,
    Buffer.from(trust.issuerPublicKey, "hex"),
  );
  const valid = yield* signature.verify(
    key,
    decoded.signature,
    Buffer.concat([DOMAIN, decoded.payload]),
  );
  if (!valid) return yield* new InvalidAssertion();
  return decoded.claims;
});
