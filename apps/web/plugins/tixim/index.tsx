import { FolderGit2Icon, WaypointsIcon } from "lucide-react";
import type { WebPlugin } from "../../src/plugins/api";
import { lazy, Suspense } from "react";
import { rehypeWorkflowReferences } from "./markdownWorkflowReferences";
import { useSidebarWorkflowThreads } from "./sidebarThreads";
import { useTiximProjectGrouping } from "./projectGrouping";
import { makeTiximEndpointGateway, TIXIM_PLUGIN_ID } from "./endpointGateway";
const MarkdownWorkflowReference = lazy(() =>
  import("./MarkdownWorkflowReference").then((module) => ({
    default: module.MarkdownWorkflowReference,
  })),
);
const ThreadWorkflowsControl = lazy(() =>
  import("./ThreadWorkflowsControl").then((module) => ({ default: module.ThreadWorkflowsControl })),
);

const TiximSidebarUtility = lazy(() =>
  import("./TiximConsole").then((module) => ({ default: module.TiximSidebarUtility })),
);

const WorkflowsRowAction = lazy(() =>
  import("./WorkflowsRowAction").then((module) => ({ default: module.WorkflowsRowAction })),
);

const ProviderSettings = lazy(() =>
  import("./ProviderSettings").then((module) => ({ default: module.ProviderSettings })),
);

const ConnectionSetup = lazy(() =>
  import("./ConnectionSetup").then((module) => ({ default: module.ConnectionSetup })),
);
const EndpointSetup = lazy(() =>
  import("./EndpointSetup").then((module) => ({ default: module.EndpointSetup })),
);
const ProjectSettings = lazy(() =>
  import("./ProjectIntegration").then((module) => ({ default: module.ProjectSettings })),
);
const ProjectImport = lazy(() =>
  import("./ProjectIntegration").then((module) => ({ default: module.ProjectImport })),
);
const TiximPeerPairing = lazy(() =>
  import("./TiximPeerPairing").then((module) => ({ default: module.TiximPeerPairing })),
);
export const tiximPlugin: WebPlugin = {
  useProjectGrouping: useTiximProjectGrouping,
  ProjectSettings,
  ProjectImport,
  connectionSetups: [
    {
      id: TIXIM_PLUGIN_ID,
      title: "Tixim",
      description: "Connect to a tixim project sandbox over its tix-* SSH alias.",
      icon: <FolderGit2Icon aria-hidden className="size-4" />,
      available: (bridge) => bridge?.discoverTiximProjects !== undefined,
      Component: ConnectionSetup,
    },
    {
      id: "tixim-endpoint",
      title: "Tixim endpoint",
      description: "Reach a T3 server that tixim serves as a service endpoint.",
      icon: <WaypointsIcon aria-hidden className="size-4" />,
      // Shown on the web too, where it explains how to forward the endpoint by hand.
      available: () => true,
      Component: EndpointSetup,
    },
  ],
  connectionGateway: makeTiximEndpointGateway(() =>
    typeof window === "undefined" ? undefined : window.desktopBridge,
  ),
  providerSettings: { driverKind: "tixim", Component: ProviderSettings },
  pairingMethod: { bootstrapMethod: "tixim-peer", Component: TiximPeerPairing },
  id: "tixim",
  markdown: {
    rehypePlugins: [rehypeWorkflowReferences],
    renderAnchor: ({ properties, children, threadRef }) => {
      const hid = properties.dataWorkflowHid;
      if (typeof hid !== "string") return null;
      return threadRef ? (
        <Suspense fallback={<span>{hid}</span>}>
          <MarkdownWorkflowReference
            environmentId={threadRef.environmentId}
            threadId={threadRef.threadId}
            hid={hid}
          />
        </Suspense>
      ) : (
        <span>{children}</span>
      );
    },
  },
  ThreadHeader: ThreadWorkflowsControl,
  SidebarUtility: TiximSidebarUtility,
  sidebarThreads: { useThreads: useSidebarWorkflowThreads, RowAction: WorkflowsRowAction },
  threadDetails: {
    id: "workflows",
    label: "Workflows",
    defaultVisible: true,
    Component: (props) => <ThreadWorkflowsControl {...props} displayMode="panel" />,
  },
};
