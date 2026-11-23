import { describe, expect, it } from "vite-plus/test";

import { parseTiximProxyHeader } from "./proxyProtocolV2.ts";

const SIGNATURE = [0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a];
const PEER = Buffer.alloc(32, 0).map((_, index) => index * 7);
const PEER_HEX = Buffer.from(PEER).toString("hex");

const tlv = (type: number, value: Uint8Array | string) => {
  const bytes = typeof value === "string" ? Buffer.from(value) : Buffer.from(value);
  return Buffer.concat([Buffer.of(type, bytes.length >> 8, bytes.length & 0xff), bytes]);
};

/** Encodes a header the way tixim's daemon does, with a declared TLV length. */
const header = (tlvs: ReadonlyArray<Buffer>, declaredLength?: number) => {
  const payload = Buffer.concat(tlvs);
  const length = declaredLength ?? payload.length;
  return Buffer.concat([
    Buffer.from(SIGNATURE),
    Buffer.of(0x21, 0x00, length >> 8, length & 0xff),
    payload,
  ]);
};

const daemonTlvs = [
  tlv(0x01, "t3/http"),
  tlv(0x05, Buffer.of(0, 0, 0, 0, 0, 0, 0x01, 0x02)),
  tlv(0xe0, PEER),
  tlv(0xe1, "t3"),
  tlv(0xe2, Buffer.of(1)),
];

describe("parseTiximProxyHeader", () => {
  it("reads the peer and stream context and stops at the request bytes", () => {
    const encoded = header(daemonTlvs);
    const request = Buffer.from("GET / HTTP/1.1\r\n\r\n");
    expect(parseTiximProxyHeader(Buffer.concat([encoded, request]))).toEqual({
      _tag: "Complete",
      length: encoded.length,
      header: { peerId: PEER_HEX, alpn: "t3/http", endpointName: "t3", streamId: "258" },
    });
  });

  it("skips TLV types it does not know", () => {
    const parsed = parseTiximProxyHeader(header([tlv(0xf3, "future"), tlv(0xe0, PEER)]));
    expect(parsed).toMatchObject({ _tag: "Complete", header: { peerId: PEER_HEX } });
  });

  it("waits for the rest of a header that is cut short", () => {
    const encoded = header(daemonTlvs);
    for (const length of [0, 5, 15, 16, encoded.length - 1]) {
      expect(parseTiximProxyHeader(encoded.subarray(0, length))).toEqual({ _tag: "Incomplete" });
    }
  });

  it.each([
    ["no PROXY header", Buffer.from("GET / HTTP/1.1\r\n")],
    ["a partial wrong signature", Buffer.of(0x0d, 0x0a, 0x47)],
    ["a TLV section over 4096 bytes", header([], 4097)],
    ["no peer id", header([tlv(0x01, "t3/http"), tlv(0xe1, "t3")])],
    ["a short peer id", header([tlv(0xe0, PEER.subarray(0, 31))])],
    ["a long peer id", header([tlv(0xe0, Buffer.concat([PEER, Buffer.of(0)]))])],
    ["two peer ids", header([tlv(0xe0, PEER), tlv(0xe0, Buffer.alloc(32, 1))])],
    ["a TLV running past the declared length", header([tlv(0xe0, PEER)], 20)],
    [
      "a v1 or LOCAL command byte",
      Buffer.concat([Buffer.from(SIGNATURE), Buffer.of(0x20, 0, 0, 0)]),
    ],
  ])("rejects %s", (_, bytes) => {
    expect(parseTiximProxyHeader(bytes)._tag).toBe("Invalid");
  });
});
