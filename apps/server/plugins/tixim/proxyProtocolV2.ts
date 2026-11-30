// Reads the HAProxy PROXY v2 header tixim's daemon writes ahead of every proxied iroh stream
// (crates/tix-iroh-transport/src/proxy_v2.rs in tixim).

const SIGNATURE = Buffer.of(0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a);
const VERSION_COMMAND = 0x21;
const FAMILY_TRANSPORT = 0x00;
const PREFIX_LENGTH = 16;
const MAX_PAYLOAD_LENGTH = 4096;
const MAX_TLV_VALUE_LENGTH = 1024;

const TLV_ALPN = 0x01;
const TLV_UNIQUE_ID = 0x05;
const TLV_ENDPOINT_ID = 0xe0;
const TLV_ENDPOINT_NAME = 0xe1;
const TLV_FORMAT_VERSION = 0xe2;

export interface TiximProxyHeader {
  /** The dialing peer's Ed25519 public key, 64 lowercase hex characters. */
  readonly peerId: string;
  readonly alpn?: string;
  readonly endpointName?: string;
  /** The daemon's stream counter, in decimal. */
  readonly streamId?: string;
}

export type TiximProxyHeaderParse =
  | { readonly _tag: "Incomplete" }
  | { readonly _tag: "Invalid"; readonly reason: string }
  | { readonly _tag: "Complete"; readonly length: number; readonly header: TiximProxyHeader };

const invalid = (reason: string): TiximProxyHeaderParse => ({ _tag: "Invalid", reason });
const utf8 = new TextDecoder("utf-8", { fatal: true });
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/** Parses the header at the start of `bytes`; a peer id is mandatory. */
export function parseTiximProxyHeader(bytes: Uint8Array): TiximProxyHeaderParse {
  const signatureBytes = Math.min(bytes.length, SIGNATURE.length);
  for (let index = 0; index < signatureBytes; index++) {
    if (bytes[index] !== SIGNATURE[index]) return invalid("signature");
  }
  if (bytes.length < PREFIX_LENGTH) return { _tag: "Incomplete" };
  if (bytes[12] !== VERSION_COMMAND) return invalid("version");
  if (bytes[13] !== FAMILY_TRANSPORT) return invalid("family");
  const payloadLength = (bytes[14]! << 8) | bytes[15]!;
  if (payloadLength > MAX_PAYLOAD_LENGTH) return invalid("payload too large");
  const length = PREFIX_LENGTH + payloadLength;
  if (bytes.length < length) return { _tag: "Incomplete" };

  const tlvs = new Map<number, Uint8Array>();
  let offset = PREFIX_LENGTH;
  while (offset < length) {
    if (length - offset < 3) return invalid("tlv overrun");
    const type = bytes[offset]!;
    const valueLength = (bytes[offset + 1]! << 8) | bytes[offset + 2]!;
    const start = offset + 3;
    if (valueLength > MAX_TLV_VALUE_LENGTH) return invalid("tlv too large");
    if (length - start < valueLength) return invalid("tlv overrun");
    // Two peer ids would leave the identity ambiguous.
    if (tlvs.has(type) && type === TLV_ENDPOINT_ID) return invalid("duplicate endpoint id");
    tlvs.set(type, bytes.subarray(start, start + valueLength));
    offset = start + valueLength;
  }

  const endpointId = tlvs.get(TLV_ENDPOINT_ID);
  if (endpointId === undefined) return invalid("missing endpoint id");
  if (endpointId.length !== 32) return invalid("endpoint id length");
  const version = tlvs.get(TLV_FORMAT_VERSION);
  if (version !== undefined && version.length !== 1) return invalid("format version length");
  const alpn = tlvs.get(TLV_ALPN);
  const name = tlvs.get(TLV_ENDPOINT_NAME);
  let endpointName: string | undefined;
  try {
    endpointName = name === undefined ? undefined : utf8.decode(name);
  } catch {
    return invalid("endpoint name");
  }
  const uniqueId = tlvs.get(TLV_UNIQUE_ID);
  return {
    _tag: "Complete",
    length,
    header: {
      peerId: hex(endpointId),
      ...(alpn === undefined ? {} : { alpn: Buffer.from(alpn).toString("latin1") }),
      ...(endpointName === undefined ? {} : { endpointName }),
      ...(uniqueId === undefined || uniqueId.length === 0
        ? {}
        : { streamId: BigInt(`0x${hex(uniqueId)}`).toString() }),
    },
  };
}
