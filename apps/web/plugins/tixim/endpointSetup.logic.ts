import type { DesktopTiximEndpoint } from "@t3tools/contracts";

export interface EndpointRow {
  readonly endpoint: DesktopTiximEndpoint;
  readonly options: { readonly context: string; readonly target: string };
  readonly title: string;
  readonly saved: boolean;
}

/** Endpoints not yet saved come first; saved ones stay listed so the list matches `tix endpoint ls`. */
export function endpointRows(
  endpoints: ReadonlyArray<DesktopTiximEndpoint>,
  context: string,
  savedConnections: ReadonlyArray<Readonly<Record<string, string>>>,
): ReadonlyArray<EndpointRow> {
  const saved = new Set(
    savedConnections.map((options) => JSON.stringify([options.context ?? "", options.target])),
  );
  return endpoints
    .map((endpoint) => ({
      endpoint,
      options: { context, target: endpoint.target },
      title: `Tixim ${endpoint.target}`,
      saved: saved.has(JSON.stringify([context, endpoint.target])),
    }))
    .sort((a, b) => Number(a.saved) - Number(b.saved));
}
