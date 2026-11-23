import type { EndpointTransport } from "../src/endpointSocket.ts";
import { pluginActive } from "./active.ts";
import { endpointTransport } from "./tixim/endpointTransport.ts";

export const pluginEndpointTransport: EndpointTransport | undefined = pluginActive
  ? endpointTransport
  : undefined;
