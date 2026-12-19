import { act, cleanup, render } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import type { ComponentProps, ReactNode } from "react";
import type { ResidentSessionRow, SessionHistoryEntry, SessionId, WorkspaceId, WorkspaceListReadModel } from "@omp-studio/client-contract";
import { __resetComposerDraftBooksForTests } from "../../../composer/draftStore";
import { DockProvider } from "../../../dock/DockContext";
import { I18nProvider, type Locale } from "../../../i18n";
import { WORKBENCH_PANELS } from "../../../panels/registry";
import { PreviewModeProvider } from "../../../preview/PreviewContext";
import { PreviewDirectorySource } from "../../../preview/directoryPreview";
import { PREVIEW_MODE_STORAGE_KEY } from "../../../preview/mode";
import type { RemoteApi, RemoteConnectionProfile, RemoteConnectionStatus, RemoteTargetKind } from "../../../../../desktop/src/remote/shared";
import { ExecutionTargets, type ExecutionInventorySnapshot } from "../../../workspaces/ExecutionTargets";
import { AppSidebar } from "../../AppSidebar";
import { __resetForkTreeForTests } from "../../forkTree";
import { ConversationDirectoryHub } from "../directoryHub";
import type { DirectoryEntry } from "../types";
import type { DirectoryActions } from "../view";
import { useDirectoryActions } from "../useDirectoryActions";
import { A, host, page, time, track } from "./fixture";

vi.mock("../../../TerminalPane", () => ({ TerminalPane: () => null }));

afterEach(() => {
  cleanup();
  localStorage.removeItem(PREVIEW_MODE_STORAGE_KEY);
  __resetForkTreeForTests();
  __resetComposerDraftBooksForTests();
  vi.restoreAllMocks();
});

export type SidebarProps = ComponentProps<typeof AppSidebar>;
export type Options = {
  language?: Locale;
  preview?: boolean;
  marks?: boolean;
  entries?: readonly DirectoryEntry[];
  legacy?: readonly SessionHistoryEntry[];
  residents?: readonly ResidentSessionRow[];
  workspaceId?: WorkspaceId;
  workspaces?: WorkspaceListReadModel;
  active?: SessionId;
  limit?: number;
  chrome?: Partial<SidebarProps["chrome"]>;
  props?: Partial<Pick<SidebarProps, "updateBadge" | "railCollapsed" | "onOpenAppUpdateDialog">>;
  actions?: DirectoryActions;
  configure?: (server: ReturnType<typeof host>) => void;
  environments?: ReadonlyArray<{
    id: string; kind: RemoteTargetKind; name: string; connected?: boolean;
    workspaceId: WorkspaceId; workspaceName: string; entries?: readonly DirectoryEntry[];
  }>;
};

export async function setupDirectory(options: Options = {}) {
  const server = host(!options.legacy);
  const remoteServers = new Map<string, ReturnType<typeof host>>();
  const environments = options.environments ?? [];
  const workspaceId = options.workspaceId ?? A;
  const workspaces = options.workspaces ?? {
    workspaces: [{ workspaceId, name: "omp-studio", active: true, lastOpenedAt: time(0) }], activeWorkspaceId: workspaceId,
  };
  server.bootstrap({ ...server.boot, surface: { ...server.boot.surface, fileReveal: true, terminalAttach: true },
    residents: { residents: options.residents ?? [], generatedAt: time(0) } });
  server.index.mockImplementation(input => page(input.workspaceId, 1, options.entries ?? []));
  if (options.legacy) server.reads["history.list"].mockReturnValue({ entries: options.legacy, total: options.legacy.length });
  options.configure?.(server);
  const profiles: RemoteConnectionProfile[] = [];
  const statuses: RemoteConnectionStatus[] = [];
  const targetCatalogs = new Map<null | string, WorkspaceListReadModel>([[null, workspaces]]);
  const connected = [{ targetId: null as string | null, client: server.client, generation: 1 }];
  for (const env of environments) {
    const remote = host(true);
    remoteServers.set(env.id, remote);
    remote.index.mockImplementation(input => page(input.workspaceId, 1, env.entries ?? []));
    remote.bootstrap({ ...remote.boot, residents: { residents: [], generatedAt: time(0) } });
    profiles.push({ id: env.id, kind: env.kind, name: env.name, host: env.name,
      workspaces: [{ workspaceId: env.workspaceId, name: env.workspaceName, root: "/" + env.workspaceId }] });
    statuses.push({ id: env.id, state: env.connected ? "connected" : "disconnected", generation: 1 });
    if (env.connected) {
      targetCatalogs.set(env.id, { workspaces: [{ workspaceId: env.workspaceId, name: env.workspaceName, lastOpenedAt: time(0), active: true }], activeWorkspaceId: env.workspaceId });
      connected.push({ targetId: env.id, client: remote.client, generation: 1 });
    }
  }
  const inventory: ExecutionInventorySnapshot = {
    inventory: { profiles, statuses, activeId: null }, targetCatalogs,
    connected,
  };
  const hub = track(new ConversationDirectoryHub({
    language: options.language ?? "zh",
    targets: { getInventorySnapshot: () => inventory, subscribeInventory: () => () => {},
      listConnectedTargets: () => inventory.connected,
      readyClient: async target => target === null ? server.client : remoteServers.get(target!)?.client ?? server.client },
  }));
  const target = hub.getTarget(null)!;
  await target.connect(server.client, 1);
  const store = hub.getProject(null, workspaceId)!;
  if (options.active) hub.setFocused({ targetId: null, workspaceId, sessionId: options.active });
  if (options.limit) store.setExpanded(true, options.limit);
  return { server, hub, target, store, workspaceId, remoteServers, environments };
}

export async function mountSidebar(options: Options = {}) {
  const { hub, target, store, server, workspaceId, remoteServers, environments } = await setupDirectory(options);
  const preview = options.preview && track(new PreviewDirectorySource(options.language ?? "zh", options.marks ?? true));
  const source = preview || hub;
  if (preview) {
    for (const { headerRow } of preview.getSnapshot()) {
      preview.getProject(headerRow.targetId, headerRow.workspaceId)!.setExpanded(headerRow.workspaceId === "p1", options.limit ?? 6);
    }
  }
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, preview ? "1" : "0");
  const chrome = {
    collapsed: false, skillsOpen: false, explorerOpen: false, theme: "light", sidebarWidth: 272,
    splitRatio: 0.46, skillsEnabledCount: 0, projectShellAction: null, ...options.chrome,
  } as SidebarProps["chrome"];
  const run = vi.fn<DirectoryActions["run"]>();
  const noop = () => {};
  function Sidebar() {
    const actions = useDirectoryActions({
      directory: source, workspace: undefined, targetId: null, chrome, go: noop, beginNavigation: () => () => true,
      openRemoteSession: async () => false, openBound: noop,
      desktopReason: chrome.projectShellFunctionsUnavailable, rename: noop, remove: noop, pinChanged: noop,
      localFiles(action, row) {
        const project = { id: row.workspaceId, name: row.workspaceName };
        if (action === "openEditor") chrome.onOpenProjectInEditor(project);
        else chrome.onOpenProjectDirectory(project);
      },
      archive: row => { if (row.threadId) chrome.onArchivePreviewThread(row.threadId); },
      discard: draft => chrome.onDiscardDraft(draft),
    });
    return <AppSidebar route="workbench" chrome={chrome} client={server.client} onRoute={noop} directory={source}
      directoryActions={options.actions ?? (options.chrome ? actions : { run, createProject: noop, pickProject: noop })}
      onOpenAppUpdateDialog={noop} {...options.props} />;
  }
  let remoteApi: RemoteApi | undefined;
  if (environments.length) {
    const profiles: RemoteConnectionProfile[] = environments.map(env => ({ id: env.id, kind: env.kind, name: env.name, host: env.name,
      workspaces: [{ workspaceId: env.workspaceId, name: env.workspaceName, root: "/" + env.workspaceId }] }));
    const statuses: RemoteConnectionStatus[] = environments.map(env => ({ id: env.id, state: env.connected ? "connected" : "disconnected", generation: 1 }));
    remoteApi = {
      list: vi.fn(async () => ({ profiles, statuses, activeId: null })),
      onChanged: () => () => {},
      onEvent: () => () => {},
      select: vi.fn(async () => {}),
      bootstrap: vi.fn(async () => structuredClone(server.boot)),
      save: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn(),
      query: vi.fn(async () => ({ ok: true, result: { workspaces: [], activeWorkspaceId: undefined } })),
      command: vi.fn(),
    } as unknown as RemoteApi;
    const previous = globalThis.ompStudioRemote;
    globalThis.ompStudioRemote = remoteApi;
    track({ dispose: () => { globalThis.ompStudioRemote = previous; } });
  }
  const wrapped = (sidebar: ReactNode) => environments.length
    ? <ExecutionTargets client={server.client}>{() => sidebar}</ExecutionTargets>
    : sidebar;
  const element = (language: Locale) => <I18nProvider forcedLanguage={language}>
    <PreviewModeProvider switchEnabled><DockProvider definitions={WORKBENCH_PANELS}>{wrapped(<Sidebar />)}</DockProvider></PreviewModeProvider>
  </I18nProvider>;
  const view = render(element(options.language ?? "zh"));
  let revision = 1;
  return {
    ...view, hub, target, store, server, run, preview, remoteServers,
    setLanguage(language: Locale) {
      act(() => source.setLanguage(language));
      view.rerender(element(language));
    },
    focus(sessionId?: SessionId) {
      act(() => hub.setFocused(sessionId ? { targetId: null, workspaceId, sessionId } : undefined));
    },
    replace(entries: readonly DirectoryEntry[]) {
      act(() => store.replaceCatalog({ entries, workspaceRevision: ++revision, detailsRevision: revision }, Date.now()));
    },
    residents(rows: readonly ResidentSessionRow[]) { act(() => target.setResidents(rows)); },
    rows: () => [...view.container.querySelectorAll<HTMLElement>(".thread-row")],
    titles: () => [...view.container.querySelectorAll(".thread-row .t-scroll")].map(row => row.textContent),
  };
}
