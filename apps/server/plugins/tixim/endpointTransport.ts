import type { EndpointTransport } from "../../src/plugins/host.ts";
import { parseTiximProxyHeader } from "./proxyProtocolV2.ts";

const PEER_IDENTITY_PREFIX = "tixim-peer:";

/** The peer id a transport identity names, if tixim's endpoint socket proved it. */
export const tiximPeerId = (identity: string | undefined): string | undefined =>
  identity?.startsWith(PEER_IDENTITY_PREFIX)
    ? identity.slice(PEER_IDENTITY_PREFIX.length)
    : undefined;

export const tiximPeerIdentity = (peerId: string) => `${PEER_IDENTITY_PREFIX}${peerId}`;

/** tixim's daemon proxies each iroh stream to this socket, PROXY v2 header first. */
export const endpointTransport: EndpointTransport = {
  defaultSocketPath: process.env.TIX_ENDPOINT_T3_SOCKET || undefined,
  bootstrapMethods: ["tixim-peer"],
  parsePreamble: (bytes) => {
    const parsed = parseTiximProxyHeader(bytes);
    return parsed._tag === "Complete"
      ? {
          _tag: "Complete",
          length: parsed.length,
          identity: tiximPeerIdentity(parsed.header.peerId),
        }
      : parsed._tag === "Incomplete"
        ? parsed
        : { _tag: "Invalid" };
  },
};
