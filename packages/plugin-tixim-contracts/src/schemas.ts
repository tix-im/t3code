import * as Schema from "effect/Schema";

export const TiximContext = Schema.Struct({
  /** Empty selects the environment's current context (or its run's daemon). */
  name: Schema.String,
  label: Schema.String,
  url: Schema.String,
  status: Schema.String,
  current: Schema.Boolean,
});
export type TiximContext = typeof TiximContext.Type;

export const TiximListContextsInput = Schema.Struct({});
export type TiximListContextsInput = typeof TiximListContextsInput.Type;

export const TiximListContextsResult = Schema.Struct({
  contexts: Schema.Array(TiximContext),
});
export type TiximListContextsResult = typeof TiximListContextsResult.Type;

const TiximIconFill = Schema.Struct({ light: Schema.String, dark: Schema.String });
const TiximIcon = Schema.Struct({
  viewBox: Schema.String,
  fill: TiximIconFill,
  paths: Schema.Array(
    Schema.Struct({
      d: Schema.String,
      fillRule: Schema.optional(Schema.Literals(["evenodd", "nonzero"])),
      fill: Schema.optional(TiximIconFill),
    }),
  ),
});

/** tixim's harness icon standard: the brand's own logo and its TiX-merged variant. */
export const TiximHarnessIcon = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  plain: TiximIcon,
  tixim: TiximIcon,
});
export type TiximHarnessIcon = typeof TiximHarnessIcon.Type;

export const TiximConcreteRouting = Schema.Literals(["gateway", "native"]);
export type TiximConcreteRouting = typeof TiximConcreteRouting.Type;

export const TiximHarnessRouting = Schema.Struct({
  default: TiximConcreteRouting,
  supported: Schema.Array(TiximConcreteRouting),
});
export type TiximHarnessRouting = typeof TiximHarnessRouting.Type;

export const TiximHarness = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  authenticated: Schema.Boolean,
  /** Absent on daemons older than the harness icon standard. */
  icon: Schema.optional(TiximHarnessIcon),
  /** Absent on daemons that do not report a harness's routings. */
  routing: Schema.optional(TiximHarnessRouting),
});
export type TiximHarness = typeof TiximHarness.Type;

export const TiximListHarnessesInput = Schema.Struct({
  context: Schema.String,
});
export type TiximListHarnessesInput = typeof TiximListHarnessesInput.Type;

export const TiximListHarnessesResult = Schema.Struct({
  /** Only harnesses that speak ACP, the ones a Tixim instance can run. */
  harnesses: Schema.Array(TiximHarness),
});
export type TiximListHarnessesResult = typeof TiximListHarnessesResult.Type;

export const TiximListModelsInput = Schema.Struct({
  context: Schema.String,
  harness: Schema.String,
  routing: Schema.Literals(["default", "gateway", "native"]),
});
export type TiximListModelsInput = typeof TiximListModelsInput.Type;
const TokenCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

/** What tixim knows about a model. Unknown data is absent, never guessed. */
export const TiximModelMetadata = Schema.Struct({
  description: Schema.optional(Schema.String),
  provider: Schema.optional(Schema.String),
  source: Schema.optional(Schema.String),
  contextWindow: Schema.optional(TokenCount),
  maxOutputTokens: Schema.optional(TokenCount),
  reasoning: Schema.optional(Schema.Boolean),
  variants: Schema.optional(Schema.Array(Schema.String)),
  defaultVariant: Schema.optional(Schema.String),
  cost: Schema.optional(
    Schema.Struct({
      inputPerMillion: Schema.optional(Schema.Number),
      outputPerMillion: Schema.optional(Schema.Number),
      currency: Schema.optional(Schema.String),
    }),
  ),
});
export type TiximModelMetadata = typeof TiximModelMetadata.Type;

export const TiximModel = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  ...TiximModelMetadata.fields,
});
export type TiximModel = typeof TiximModel.Type;

export const TiximListModelsResult = Schema.Struct({
  models: Schema.Array(TiximModel),
});
export type TiximListModelsResult = typeof TiximListModelsResult.Type;

export class TiximCommandError extends Schema.TaggedError<TiximCommandError>()(
  "TiximCommandError",
  {
    message: Schema.String,
  },
) {}

export const TiximWorkflowRelationship = Schema.Literals([
  "owner",
  "tracking",
  "waiting_on",
  "untracked",
]);
export type TiximWorkflowRelationship = typeof TiximWorkflowRelationship.Type;

const TiximWorkflowStepCounts = Schema.Struct({
  running: Schema.Number,
  failed: Schema.Number,
  /** Already includes `queued`. */
  waiting: Schema.Number,
  queued: Schema.Number,
  succeeded: Schema.Number,
  skipped: Schema.Number,
});
const TiximWorkflowReportCounts = Schema.Struct({
  info: Schema.Number,
  success: Schema.Number,
  warning: Schema.Number,
  failure: Schema.Number,
});
/** Optional because saved links and older daemons have none of these. */
export const TiximWorkflowRunDetails = {
  hid: Schema.optional(Schema.String),
  definitionName: Schema.optional(Schema.String),
  projectName: Schema.optional(Schema.String),
  projectPath: Schema.optional(Schema.String),
  statusMessage: Schema.optional(Schema.String),
  waitingReason: Schema.optional(Schema.String),
  pendingInputCount: Schema.optional(Schema.Number),
  steps: Schema.optional(TiximWorkflowStepCounts),
  reports: Schema.optional(TiximWorkflowReportCounts),
  latestReport: Schema.optional(
    Schema.Struct({
      type: Schema.String,
      message: Schema.String,
      createdAt: Schema.optional(Schema.Number),
    }),
  ),
  activeSteps: Schema.optional(
    Schema.Array(Schema.Struct({ name: Schema.String, state: Schema.String })),
  ),
};

export const TiximWorkflowRun = Schema.Struct({
  daemonId: Schema.String,
  connectionId: Schema.String,
  runId: Schema.String,
  name: Schema.String,
  state: Schema.String,
  parentRunId: Schema.String,
  submittedAt: Schema.NullOr(Schema.Number),
  startedAt: Schema.NullOr(Schema.Number),
  finishedAt: Schema.NullOr(Schema.Number),
  attention: Schema.Boolean,
  source: Schema.Literals(["agent_session", "automatic", "manual"]),
  relationship: TiximWorkflowRelationship,
  availability: Schema.Literals(["available", "unavailable"]),
  ...TiximWorkflowRunDetails,
});
export type TiximWorkflowRun = typeof TiximWorkflowRun.Type;
export const TiximWorkflowListInput = Schema.Struct({ threadId: Schema.String });
export const TiximWorkflowConnection = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  daemonId: Schema.String,
  available: Schema.Boolean,
  loading: Schema.optional(Schema.Boolean),
  error: Schema.optional(Schema.String),
});
export type TiximWorkflowConnection = typeof TiximWorkflowConnection.Type;
export const TiximConnectionsInput = Schema.Struct({});
export const TiximConnectionsResult = Schema.Struct({
  connections: Schema.Array(TiximWorkflowConnection),
});
export const TiximProjectDirectory = Schema.Struct({
  path: Schema.String,
  branch: Schema.optional(Schema.NullOr(Schema.String)),
  is_primary: Schema.Boolean,
  source: Schema.String,
});
export const TiximProject = Schema.Struct({
  project_id: Schema.String,
  name: Schema.String,
  directory: Schema.String,
  workspace_id: Schema.String,
  directories: Schema.Array(TiximProjectDirectory),
});
export const TiximProjectLink = Schema.Struct({
  projectId: Schema.String,
  connectionId: Schema.String,
  daemonUrl: Schema.String,
  tiximProjectId: Schema.String,
  tiximProjectName: Schema.String,
  primaryPath: Schema.String,
  lastError: Schema.NullOr(Schema.String),
});
export const TiximProjectsInput = Schema.Struct({
  connectionId: Schema.String,
  projectIds: Schema.optional(Schema.Array(Schema.String)),
});
export const TiximProjectLinksInput = Schema.Struct({});
export const TiximProjectLinksResult = Schema.Struct({ links: Schema.Array(TiximProjectLink) });
export type TiximProjectsInput = typeof TiximProjectsInput.Type;
export const TiximProjectsResult = Schema.Struct({
  projects: Schema.Array(TiximProject),
  links: Schema.Array(TiximProjectLink),
  daemonUrl: Schema.String,
  suggestedProjectId: Schema.optional(Schema.String),
});
export type TiximProjectsResult = typeof TiximProjectsResult.Type;
export const TiximProjectLinkInput = Schema.Struct({
  connectionId: Schema.String,
  projectIds: Schema.Array(Schema.String),
  tiximProjectId: Schema.optional(Schema.String),
  create: Schema.optional(Schema.Boolean),
});
export type TiximProjectLinkInput = typeof TiximProjectLinkInput.Type;
export const TiximProjectImportInput = Schema.Struct({
  connectionId: Schema.String,
  tiximProjectId: Schema.String,
});
export type TiximProjectImportInput = typeof TiximProjectImportInput.Type;
export const TiximProjectUnlinkInput = Schema.Struct({
  projectId: Schema.String,
});
export type TiximProjectUnlinkInput = typeof TiximProjectUnlinkInput.Type;
export const TiximProjectSyncInput = Schema.Struct({ connectionId: Schema.String });
export type TiximProjectSyncInput = typeof TiximProjectSyncInput.Type;
export const TiximWorkflowListResult = Schema.Struct({
  runs: Schema.Array(TiximWorkflowRun),
  connections: Schema.Array(TiximWorkflowConnection),
  /** The thread is snoozed until its attached workflows settle. */
  snoozed: Schema.optional(Schema.Boolean),
});
export const TiximWorkflowOverviewInput = Schema.Struct({});
export type TiximWorkflowOverviewInput = typeof TiximWorkflowOverviewInput.Type;
export const TiximThreadWorkflows = Schema.Struct({
  threadId: Schema.String,
  /** Saved snapshots, not live reads, so states can lag the daemon by one wait sweep. */
  runs: Schema.Array(TiximWorkflowRun),
  /** `daemonId/runId` of runs a workflow snooze or an agent's workflow wait holds the thread for. */
  waitingOn: Schema.Array(Schema.String),
});
export type TiximThreadWorkflows = typeof TiximThreadWorkflows.Type;
export const TiximWorkflowOverview = Schema.Struct({
  threads: Schema.Array(TiximThreadWorkflows),
});
export const TiximWorkflowSearchInput = Schema.Struct({
  threadId: Schema.String,
  connectionId: Schema.String,
  query: Schema.String,
  mentionedOnly: Schema.optional(Schema.Boolean),
  /** Ask the daemon to match its full history, which takes seconds instead of milliseconds. */
  includeHistory: Schema.optional(Schema.Boolean),
});
export const TiximWorkflowLinkInput = Schema.Struct({
  threadId: Schema.String,
  connectionId: Schema.String,
  daemonId: Schema.String,
  runId: Schema.String,
  attach: Schema.Boolean,
  relationship: Schema.optional(TiximWorkflowRelationship),
});
export const TiximWorkflowWaitInput = Schema.Struct({
  threadId: Schema.String,
  waiting: Schema.optional(Schema.Boolean),
  relationships: Schema.optional(Schema.Array(TiximWorkflowRelationship)),
  timeoutSeconds: Schema.optional(
    Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(2592000)),
  ),
});
export type TiximWorkflowWaitInput = typeof TiximWorkflowWaitInput.Type;
export const TiximWorkflowWaitResult = Schema.Struct({
  status: Schema.Literals(["waiting", "settled", "cancelled"]),
  runCount: Schema.Int,
  deadline: Schema.NullOr(Schema.Number),
  next: Schema.String,
});
export const TiximWorkflowSnoozeInput = Schema.Struct({
  threadId: Schema.String,
  snoozing: Schema.Boolean,
});
export type TiximWorkflowSnoozeInput = typeof TiximWorkflowSnoozeInput.Type;
export const TiximWorkflowSnoozeResult = Schema.Struct({
  status: Schema.Literals(["snoozed", "settled", "cancelled"]),
  runCount: Schema.Int,
});
export const TiximWorkflowNotification = Schema.Struct({
  daemonId: Schema.String,
  runId: Schema.String,
  kind: Schema.Literals(["terminal", "attention"]),
  state: Schema.String,
  createdAt: Schema.Number,
});
export const TiximWorkflowPollResult = Schema.Struct({
  notifications: Schema.Array(TiximWorkflowNotification),
  next: Schema.String,
});
export const TiximFlowRpcInput = Schema.Struct({
  /** Scopes the request to a daemon linked to this thread. Omitted by the daemon-wide console. */
  threadId: Schema.optional(Schema.String),
  connectionId: Schema.String,
  daemonId: Schema.String,
  method: Schema.String,
  body: Schema.String.check(Schema.isMaxLength(12 * 1024 * 1024)),
});
export const TiximWorkflowLogInput = Schema.Struct({
  threadId: Schema.String,
  daemonId: Schema.String,
  runId: Schema.String,
});
export const TiximWorkflowLogResult = Schema.Struct({
  lines: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      text: Schema.String,
      step: Schema.optional(Schema.String),
    }),
  ),
  finished: Schema.Boolean,
});

export type TiximWorkflowLinkInput = typeof TiximWorkflowLinkInput.Type;
export type TiximWorkflowSearchInput = typeof TiximWorkflowSearchInput.Type;
export type TiximFlowRpcInput = typeof TiximFlowRpcInput.Type;
export type TiximWorkflowLogInput = typeof TiximWorkflowLogInput.Type;
export type TiximConnectionsInput = typeof TiximConnectionsInput.Type;

export const DesktopTiximProjectSchema = Schema.Struct({
  project: Schema.String,
  alias: Schema.String,
  directory: Schema.String,
  configured: Schema.Boolean,
});
export type DesktopTiximProject = typeof DesktopTiximProjectSchema.Type;

/** The ALPN a T3 server's Tixim endpoint serves. */
export const TIXIM_T3_ENDPOINT_ALPN = "t3code/http/1";

/** `context` is the tix context name; empty selects the CLI's current context. */
export const DesktopTiximEndpointRef = Schema.Struct({
  context: Schema.String,
  /** `<service>[/<instance>]/<endpoint>`, as `tix endpoint forward` takes it. */
  target: Schema.String,
});
export type DesktopTiximEndpointRef = typeof DesktopTiximEndpointRef.Type;

export const DesktopTiximEndpoint = Schema.Struct({
  target: Schema.String,
  /** `namespace/name` of the owning service. */
  service: Schema.String,
  instance: Schema.String,
  name: Schema.String,
  bound: Schema.Boolean,
  activeStreams: Schema.String,
});
export type DesktopTiximEndpoint = typeof DesktopTiximEndpoint.Type;

export const DesktopTiximEndpointForwarder = Schema.Struct({
  httpBaseUrl: Schema.String,
  wsBaseUrl: Schema.String,
  endpointId: Schema.String,
});
export type DesktopTiximEndpointForwarder = typeof DesktopTiximEndpointForwarder.Type;

export const DesktopTiximEndpointSessionInput = Schema.Struct({
  httpBaseUrl: Schema.String,
  label: Schema.String,
});
export type DesktopTiximEndpointSessionInput = typeof DesktopTiximEndpointSessionInput.Type;

export const DesktopTiximEndpointSession = Schema.Struct({
  peerId: Schema.String,
  sessionToken: Schema.String,
  expiresAt: Schema.String,
});
export type DesktopTiximEndpointSession = typeof DesktopTiximEndpointSession.Type;

export interface TiximDesktopBridge {
  discoverTiximProjects?: () => Promise<readonly DesktopTiximProject[]>;
  installTiximSshConfig?: () => Promise<void>;
  listTiximContexts?: () => Promise<readonly TiximContext[]>;
  listTiximEndpoints?: (context: string) => Promise<readonly DesktopTiximEndpoint[]>;
  /** This machine's tixim device id, or null when the CLI cannot report it. */
  getTiximDeviceId?: () => Promise<string | null>;
  /** Starts or reuses this machine's forwarder to the endpoint. */
  ensureTiximEndpointForwarder?: (
    endpoint: DesktopTiximEndpointRef,
  ) => Promise<DesktopTiximEndpointForwarder>;
  stopTiximEndpointForwarder?: (endpoint: DesktopTiximEndpointRef) => Promise<void>;
  /** Mints a bearer session bound to this device through a running forwarder. */
  mintTiximEndpointSession?: (
    input: DesktopTiximEndpointSessionInput,
  ) => Promise<DesktopTiximEndpointSession>;
}
