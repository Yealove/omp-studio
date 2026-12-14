/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useState, type ComponentProps } from "react";
import type { ClientBootstrap, ClientEvent, EventCursor, SessionId, WorkspaceId } from "@omp-studio/client-contract";
import { contractFixtures } from "@omp-studio/testkit";
import type { RemoteApi } from "../../../desktop/src/remote/shared";
import { AppSidebar } from "../App";
import { DockProvider } from "../dock/DockContext";
import { I18nProvider } from "../i18n";
import { WORKBENCH_PANELS } from "../panels/registry";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { ExecutionTargets } from "../workspaces/ExecutionTargets";
import type { UnifiedProjectItem } from "../workspaces/unifiedProjects";

vi.mock("../TerminalPane", () => ({ TerminalPane: () => null }));
afterEach(() => { cleanup(); globalThis.ompStudioRemote = undefined; localStorage.clear(); });

const workspaceId = "workspace-a" as WorkspaceId;
const localClient = {
  query: vi.fn(async () => ({ workspaces: [], activeWorkspaceId: undefined })),
  command: vi.fn(),
  subscribe: vi.fn(() => () => undefined),
  bootstrap: vi.fn(),
  close: vi.fn(),
} as unknown as ComponentProps<typeof AppSidebar>["client"];

function state() {
  return {
    loading: false,
    route: "workbench",
    events: [],
    model: { workspaces: { workspaces: [{ workspaceId, name: "omp-studio", lastOpenedAt: "2026-08-25T00:00:00.000Z", active: true }], activeWorkspaceId: workspaceId } },
    clientState: { connection: {}, interaction: {}, entities: { snapshot: { sessionId: "session-other" } } },
  } as unknown as ComponentProps<typeof AppSidebar>["state"];
}

function remoteProject(targetId: string, workspaceId: WorkspaceId, name: string, kind: "ssh" | "wsl" = "wsl"): UnifiedProjectItem {
  return { key: `${targetId}:${workspaceId}`, targetId, targetKind: kind, workspaceId, name, root: "", active: false, live: true };
}

function targetHistory(entries: ReadonlyArray<unknown>) {
  const project = { status: "ready", generation: 1, requestedLimit: 20, model: { entries, total: entries.length } };
  const store = { subscribe: () => () => {}, getProject: () => project, load: vi.fn(), loadMore: vi.fn() };
  return {
    store: () => store,
    readyClient: async () => localClient,
    toggle: vi.fn(),
    showMore: vi.fn(),
    open: vi.fn(async () => {}),
  } as unknown as NonNullable<ComponentProps<typeof AppSidebar>["historyTargets"]>;
}

function renderSidebar(projects: ReadonlyArray<UnifiedProjectItem>, historyTargets: NonNullable<ComponentProps<typeof AppSidebar>["historyTargets"]>) {
  function Harness({ client }: { client: ComponentProps<typeof AppSidebar>["client"] }) {
    const [expanded, setExpanded] = useState(() => new Set([`local:${workspaceId}`, ...projects.map(item => item.key)]));
    return <AppSidebar
      state={state()}
      chrome={{
        ...chrome(),
        unifiedProjects: projects,
        expandedProjects: expanded,
        onToggleProject: project => setExpanded(current => {
          const key = projects.find(item => item.workspaceId === project.id)?.key ?? `local:${project.id}`;
          const next = new Set(current);
          if (next.has(key)) next.delete(key); else next.add(key);
          return next;
        }),
        projectHistories: {},
      }}
      client={client}
      historyTargets={historyTargets}
      onRoute={() => undefined}
      onOpenAppUpdateDialog={() => undefined}
    />;
  }
  return render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider><DockProvider definitions={WORKBENCH_PANELS}>
    <ExecutionTargets client={localClient}>{client => <Harness client={client} />}</ExecutionTargets>
  </DockProvider></PreviewModeProvider></I18nProvider>);
}

function chrome() {
  return {
    collapsed: false, skillsOpen: false, explorerOpen: false, projectListExpanded: true,
    expandedProjects: new Set([String(workspaceId)]), provisionalThreads: [], activeProvisionalSessionId: undefined,
    theme: "light", sidebarWidth: 272, splitRatio: 0.46, selectedHistoryId: null, selectedProject: null,
    skillsEnabledCount: 0, previewProjectId: "p1", previewThreadId: "t0", projectThreadLimits: {},
    hiddenPreviewThreads: new Set<string>(), projectShellAction: null,
    onOpenProjectInEditor: vi.fn(), onOpenProjectDirectory: vi.fn(), onRenameProject: vi.fn(), onRemoveProject: vi.fn(),
    onSelectProject: vi.fn(), onOpenTerminalPanel: vi.fn(), onOpenProjectTerminal: vi.fn(),
  } as unknown as ComponentProps<typeof AppSidebar>["chrome"];
}

it("groups projects under each connected environment and loads peer threads", async () => {
  const remote = {
    list: vi.fn(async () => ({
      profiles: [{ id: "wsl", name: "Ubuntu-26.04", host: "", platform: "linux", kind: "wsl" }],
      statuses: [{ id: "wsl", state: "connected", generation: 1 }],
      activeId: null,
    })),
    onChanged: () => () => {},
    onEvent: () => () => {},
    select: vi.fn(async () => {}),
    bootstrap: vi.fn(async () => structuredClone(contractFixtures.bootstrap)),
    connect: vi.fn(),
    save: vi.fn(),
    disconnect: vi.fn(),
    query: vi.fn(async (_id: string, request: { queryName: string }) => ({ ok: true, result: request.queryName === "projects.list"
      ? { workspaces: [{ workspaceId: "remote-ws", name: "remote-project", lastOpenedAt: "2026-08-25T00:00:00.000Z" }], activeWorkspaceId: "remote-ws" }
      : { entries: [{ historyId: "h1", title: "Remote chat", lastActiveAt: "2026-08-25T00:00:00.000Z" }], total: 1 } })),
    command: vi.fn(),
  } as unknown as RemoteApi;
  globalThis.ompStudioRemote = remote;

  renderSidebar(
    [remoteProject("wsl", "remote-ws" as WorkspaceId, "remote-project")],
    targetHistory([{
      historyId: "h1", threadId: "t1", environmentId: "env-remote", sessionId: "remote-session" as SessionId,
      title: "Remote chat", startedAt: "2026-08-25T00:00:00.000Z", lastActiveAt: "2026-08-25T00:00:00.000Z",
      messageCount: 2, status: "active",
    }]),
  );

  expect(await screen.findByText("WSL · Ubuntu-26.04")).toBeTruthy();
  expect([...document.querySelectorAll(".sb-env-group-head")].some(node => node.textContent?.includes("此计算机"))).toBe(true);
  const project = (await screen.findByText("remote-project")).closest("button")!;
  fireEvent.click(project);
  expect(await screen.findByRole("button", { name: /Remote chat/ })).toBeTruthy();
});

it("lists saved environments with a red dot when disconnected and does not query them", async () => {
  const remote = {
    list: vi.fn(async () => ({
      profiles: [
        { id: "wsl", name: "Ubuntu-26.04", host: "", platform: "linux", kind: "wsl" },
        { id: "ssh", name: "dev-box", host: "dev-box", platform: "linux" },
      ],
      statuses: [{ id: "wsl", state: "connected", generation: 1 }, { id: "ssh", state: "disconnected", generation: 1 }],
      activeId: null,
    })),
    onChanged: () => () => {},
    onEvent: () => () => {},
    select: vi.fn(async () => {}),
    bootstrap: vi.fn(async () => structuredClone(contractFixtures.bootstrap)),
    connect: vi.fn(),
    save: vi.fn(),
    disconnect: vi.fn(),
    query: vi.fn(async () => ({ ok: true, result: { workspaces: [], activeWorkspaceId: undefined } })),
    command: vi.fn(),
  } as unknown as RemoteApi;
  globalThis.ompStudioRemote = remote;

  renderSidebar(
    [
      remoteProject("wsl", "remote-ws" as WorkspaceId, "remote-project"),
      remoteProject("ssh", "ssh-ws" as WorkspaceId, "dev-box-project", "ssh"),
    ],
    targetHistory([]),
  );

  const offline = (await screen.findByText("SSH · dev-box")).closest(".sb-env-group-head")!;
  expect(offline.querySelector(".dot.red")).toBeTruthy();
  const online = screen.getByText("WSL · Ubuntu-26.04").closest(".sb-env-group-head")!;
  expect(online.querySelector(".dot.green")).toBeTruthy();
  expect(await screen.findByText("dev-box-project")).toBeTruthy();
  expect(remote.query).not.toHaveBeenCalledWith("ssh", expect.anything(), expect.anything());
});

it("marks a running session in a peer environment like the active one", async () => {
  const remoteWorkspaceId = "remote-ws" as WorkspaceId;
  const remoteSessionId = "remote-session" as SessionId;
  const base = structuredClone(contractFixtures.bootstrap);
  const residents = (phase: "idle" | "running") => ({
    ...base.residents!,
    residents: [{ ...base.residents!.residents[0]!, sessionId: remoteSessionId, workspaceId: remoteWorkspaceId, phase }],
  });
  const bootstrap: ClientBootstrap = { ...base, cursor: "41" as EventCursor, residents: residents("idle") };
  type EventListener = (value: { id: string; generation: number; contextId?: string; event: ClientEvent }) => void;
  const listeners = new Set<EventListener>();
  const remote = {
    list: vi.fn(async () => ({
      profiles: [{ id: "wsl", name: "Ubuntu-26.04", host: "", platform: "linux", kind: "wsl" }],
      statuses: [{ id: "wsl", state: "connected", generation: 1 }],
      activeId: null,
    })),
    onChanged: () => () => {},
    onEvent: (listener: EventListener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    select: vi.fn(async () => {}),
    bootstrap: vi.fn(async () => structuredClone(bootstrap)),
    connect: vi.fn(),
    save: vi.fn(),
    disconnect: vi.fn(),
    query: vi.fn(async (_id: string, request: { queryName: string }) => ({ ok: true, result: request.queryName === "projects.list"
      ? { workspaces: [{ workspaceId: remoteWorkspaceId, name: "remote-project", lastOpenedAt: "2026-08-25T00:00:00.000Z" }], activeWorkspaceId: remoteWorkspaceId }
      : {
        entries: [{
          historyId: "h-remote",
          threadId: "t-remote",
          environmentId: "env-remote",
          sessionId: remoteSessionId,
          title: "Remote chat",
          startedAt: "2026-08-25T00:00:00.000Z",
          lastActiveAt: "2026-08-25T00:00:00.000Z",
          messageCount: 2,
          status: "active",
        }],
        total: 1,
      } })),
    command: vi.fn(),
  } as unknown as RemoteApi;
  globalThis.ompStudioRemote = remote;

  renderSidebar(
    [remoteProject("wsl", remoteWorkspaceId, "remote-project")],
    targetHistory([{
      historyId: "h-remote", threadId: "t-remote", environmentId: "env-remote", sessionId: remoteSessionId,
      title: "Remote chat", startedAt: "2026-08-25T00:00:00.000Z", lastActiveAt: "2026-08-25T00:00:00.000Z",
      messageCount: 2, status: "active",
    }]),
  );

  const project = (await screen.findByText("remote-project")).closest("button")!;
  fireEvent.click(project);
  const row = await screen.findByRole("button", { name: /Remote chat/ });
  expect(row.querySelector(".t-spin")).toBeNull();
  // The peer target's own event stream carries the live phase change.
  act(() => {
    for (const listener of listeners) listener({ id: "wsl", generation: 1, event: {
      authorityEpoch: base.authority.authorityEpoch,
      stateVersion: base.stateVersion,
      cursor: "42",
      occurredAt: "2026-08-25T00:00:06.000Z",
      kind: "residents.changed",
      residents: residents("running"),
    } as unknown as ClientEvent });
  });
  await waitFor(() => expect(row.querySelector(".t-spin")).toBeTruthy());
  expect(row.querySelector(".t-meta")).toBeNull();
  expect(project.querySelector(".project-flags .chip.green")?.textContent).toBe("1");
});
