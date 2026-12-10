import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type DragEvent } from "react";
import type { SessionHistoryEntry, StudioClient, WorkspaceId, WorkspaceListReadModel } from "@omp-studio/client-contract";
import type { RemoteTargetKind } from "../../../desktop/src/remote/shared";
import type { ConversationWorkspaceStore } from "../conversationWorkspace/store";
import { hostErrorMessage } from "../hostError";
import { useI18n } from "../i18n";
import { Icon, type IconName } from "../icons";
import { usePreviewMode } from "../preview/PreviewContext";
import type { ClientStateSource } from "../workbench/types";
import { PROJECT_THREADS_INITIAL } from "../workbench/sessionSelection";
import { useExecutionTarget, useOptionalExecutionTargets } from "../workspaces/ExecutionTargets";
import { executionTargetLabel } from "../workspaces/remoteStatus";
import { SidebarProjectList } from "./expandMemory";
import { applyStoredOrder, environmentOrderStore, moveVisibleId, projectOrderStore, SIDEBAR_PROJECT_DRAG_TYPE, useEnvironmentOrder, useProjectOrder } from "./orderMemory";
import { sidebarProjectOrder } from "./projectOrder";
import { sidebarThreadTitle } from "./provisionalThread";
import { relativeTime } from "./relativeTime";
import { residentForSession, residentIsRunning, residentRowsOf } from "./threadRunning";
import { waitKindFromResident } from "./threadWait";
import { ThreadCompletedChip } from "./ThreadCompletedChip";
import { ThreadSpin } from "./ThreadSpin";
import { ThreadWaitChip } from "./ThreadWaitChip";
import { useProjectHistories } from "./useProjectHistories";
import { useSidebarActivity } from "./useSidebarActivity";

export type SidebarEnvironment = {
  id: string | null;
  kind: RemoteTargetKind | "local";
  name: string;
  connected: boolean;
};

const ICONS: Record<RemoteTargetKind | "local", IconName> = { local: "monitor", ssh: "server", wsl: "terminal", container: "box" };

/**
 * Every saved execution target, local first, with its live connection state.
 * Disconnected profiles stay in the list so the sidebar can show where they
 * are and reconnect on click. Preview data has a single project environment.
 */
export function useSidebarEnvironments(): ReadonlyArray<SidebarEnvironment> {
  const target = useExecutionTarget();
  const { resolvedLanguage } = useI18n();
  const { preview } = usePreviewMode();
  const { inventory } = target;
  const zh = resolvedLanguage === "zh";
  const order = useEnvironmentOrder();
  const environments = useMemo(() => {
    if (preview) return [];
    const rows: SidebarEnvironment[] = [{ id: null, kind: "local", name: zh ? "此计算机" : "This computer", connected: true }];
    for (const profile of inventory.profiles) {
      const connected = inventory.statuses.find(status => status.id === profile.id)?.state === "connected";
      rows.push({ id: profile.id, kind: profile.kind ?? "ssh", name: profile.name, connected });
    }
    return applyStoredOrder(rows, order, (env) => env.id ?? "local");
  }, [inventory, order, preview, zh]);
  // Freeze the first observed order so connecting or reconnecting a peer cannot
  // reshuffle the list; later changes only come from an explicit move.
  useEffect(() => {
    if (preview || order !== undefined || environments.length === 0) return;
    environmentOrderStore().set(environments.map((env) => env.id ?? "local"));
  }, [environments, order, preview]);
  return environments;
}

export function EnvironmentGroupHead({
  env,
  active = false,
  busy = false,
  onActivate,
  draggable = false,
  onDragStart,
  onDragEnd,
}: {
  env: SidebarEnvironment;
  active?: boolean;
  busy?: boolean;
  onActivate?: () => void;
  draggable?: boolean;
  onDragStart?: (event: DragEvent<HTMLElement>) => void;
  onDragEnd?: () => void;
}) {
  const { t } = useI18n();
  const body = <>
    <span className="sb-env-group-icon"><Icon name={ICONS[env.kind]} extra="sm" /><span className={`dot ${env.connected ? "green" : "red"}`} aria-hidden="true" /></span>
    <span className="sb-env-group-name" title={executionTargetLabel(env.kind, env.name)}>{executionTargetLabel(env.kind, env.name)}</span>
    {draggable ? <span className="sb-env-grip" aria-hidden="true"><Icon name="grip-dots" extra="sm" /></span> : null}
    {active ? <span className="sb-env-group-tag">{t("common.current")}</span> : <Icon name="chevron-r" extra="sm" />}
  </>;
  return onActivate === undefined
    ? <div
        className="sb-env-group-head is-active"
        title={draggable ? t("shell.dragToReorder") : undefined}
        draggable={draggable}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
      >{body}</div>
    : <button
        type="button"
        className="sb-env-group-head is-peer"
        aria-busy={busy}
        disabled={busy}
        title={draggable ? t("shell.dragToReorder") : undefined}
        draggable={draggable}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onClick={onActivate}
      >{body}</button>;
}

type CatalogState =
  | { status: "loading" }
  | { status: "offline" }
  | { status: "ready"; model: WorkspaceListReadModel }
  | { status: "error"; error: string };

/** One in-flight projects.list per workspace store and target; several mounted sidebars share it. */
const inflight = new WeakMap<object, Map<string, Promise<WorkspaceListReadModel>>>();

function requestCatalog(store: ConversationWorkspaceStore | undefined, targetKey: string, client: Pick<StudioClient, "query">): Promise<WorkspaceListReadModel> {
  if (!store) return client.query("projects.list", {});
  let byTarget = inflight.get(store);
  if (!byTarget) { byTarget = new Map(); inflight.set(store, byTarget); }
  const pending = byTarget.get(targetKey);
  if (pending) return pending;
  const request = client.query("projects.list", {}).then(value => {
    store.rememberCatalog(targetKey === "local" ? null : targetKey, value);
    return value;
  });
  byTarget.set(targetKey, request);
  const clear = () => { if (byTarget.get(targetKey) === request) byTarget.delete(targetKey); };
  request.then(clear, clear);
  return request;
}

const MISSING_CLIENT = { query: async () => { throw new Error("Execution target unavailable"); } } as unknown as Pick<StudioClient, "query">;

/**
 * Project rows for a connected environment that is not the active one.
 *
 * Reads `projects.list` through the target's own client (a read does not need
 * a Runtime context), caches the catalog on the shared workspace store, and
 * loads each project's active history lazily through the same per-target
 * history store AppShell uses after switching. Threads open a document bound
 * to that target, so no global target switch is needed.
 */
export function PeerEnvironmentProjects({
  env,
  store,
  busy,
  onOpenThread,
  onNewChat,
}: {
  env: SidebarEnvironment;
  store: ConversationWorkspaceStore | undefined;
  busy: boolean;
  onOpenThread: (workspaceId: string, entry: SessionHistoryEntry) => void;
  onNewChat: (workspaceId: string) => void;
}) {
  const { t, resolvedLanguage } = useI18n();
  const registry = useOptionalExecutionTargets();
  const [client] = useState(() => registry?.client(env.id));
  const catalogClient = client ?? MISSING_CLIENT;
  const histories = useProjectHistories({ client: catalogClient, preview: false, shared: store?.history(env.id) });
  // Peer rows carry the same live status as the active environment. The target's
  // client only opens its event stream after bootstrap; residents arrive on it.
  useEffect(() => {
    if (!client || !env.connected) return;
    void client.bootstrap().catch(() => {});
  }, [client, env.connected]);
  const stateSource = client as ClientStateSource | undefined;
  const subscribeState = useCallback((listener: () => void) => stateSource?.onState?.(listener) ?? (() => {}), [stateSource]);
  const readState = useCallback(() => stateSource?.getState?.(), [stateSource]);
  const clientState = useSyncExternalStore(subscribeState, readState);
  const residentRows = residentRowsOf(clientState?.entities.residents);
  const [catalog, setCatalog] = useState<CatalogState>(() => {
    if (!env.connected) return { status: "offline" };
    const cached = store?.catalog(env.id);
    return cached ? { status: "ready", model: cached } : { status: "loading" };
  });
  const [retry, setRetry] = useState(0);
  const [dragProjectId, setDragProjectId] = useState<string | null>(null);
  const [dropProjectId, setDropProjectId] = useState<string | null>(null);
  const targetKey = env.id ?? "local";
  // The active sidebar stores its list under the same per-target memory entry,
  // so expanding here, switching to this environment, and switching back all
  // share one expansion set instead of restarting from "all collapsed".
  const projectList = useMemo(() => {
    const memory = registry?.scope(env.id, "app-shell").memory;
    if (!memory) return new SidebarProjectList(targetKey);
    const existing = memory.get("projectList") as SidebarProjectList | undefined;
    if (existing) return existing;
    const created = new SidebarProjectList(targetKey);
    memory.set("projectList", created);
    return created;
  }, [env.id, registry, targetKey]);
  const { expanded } = useSyncExternalStore(projectList.subscribe, projectList.snapshot);
  const activity = useSidebarActivity(
    (client ?? MISSING_CLIENT) as unknown as StudioClient,
    residentRows,
    histories.cache,
    expanded,
    false,
  );

  useEffect(() => {
    if (!client) return;
    if (!env.connected) { setCatalog({ status: "offline" }); return; }
    const cached = store?.catalog(env.id);
    if (cached) setCatalog({ status: "ready", model: cached });
    else setCatalog({ status: "loading" });
    let cancelled = false;
    void requestCatalog(store, env.id ?? "local", client).then(
      model => { if (!cancelled) setCatalog({ status: "ready", model }); },
      cause => { if (!cancelled) setCatalog({ status: "error", error: hostErrorMessage(cause, t("shell.noProjects")) }); },
    );
    return () => { cancelled = true; };
  }, [client, env.connected, env.id, retry, store, t]);

  const order = useProjectOrder(targetKey);
  const projects = sidebarProjectOrder(catalog.status === "ready" ? catalog.model : undefined, order);
  const activeWorkspaceId = catalog.status === "ready" ? catalog.model.activeWorkspaceId : undefined;
  const zh = resolvedLanguage === "zh";
  const projectIds = projects.map((workspace) => String(workspace.workspaceId));
  // A restored expansion (localStorage) mounts without a click; fetch its rows
  // so the running/waiting markers have somewhere to render.
  useEffect(() => {
    for (const workspace of projects) {
      const key = String(workspace.workspaceId);
      if (expanded.has(key) && histories.cache[key] === undefined) void histories.load(workspace.workspaceId, PROJECT_THREADS_INITIAL);
    }
  }, [catalog, expanded, histories.cache, histories.load, order]);
  const dragHandlers = (workspaceId: string) => ({
    draggable: true,
    onDragStart: (event: DragEvent<HTMLElement>) => {
      event.dataTransfer.setData(SIDEBAR_PROJECT_DRAG_TYPE, workspaceId);
      event.dataTransfer.effectAllowed = "move";
      setDragProjectId(workspaceId);
    },
    onDragEnd: () => { setDragProjectId(null); setDropProjectId(null); },
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!event.dataTransfer.types.includes(SIDEBAR_PROJECT_DRAG_TYPE)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setDropProjectId(workspaceId);
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      setDropProjectId((current) => current === workspaceId ? null : current);
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      const from = event.dataTransfer.getData(SIDEBAR_PROJECT_DRAG_TYPE) || dragProjectId;
      event.preventDefault();
      setDragProjectId(null);
      setDropProjectId(null);
      if (!from || from === workspaceId) return;
      const rect = event.currentTarget.getBoundingClientRect();
      projectOrderStore(targetKey).set(moveVisibleId(projectIds, from, workspaceId, event.clientY > rect.top + rect.height / 2));
    },
  });
  const toggle = (workspaceId: WorkspaceId) => {
    const key = String(workspaceId);
    const opening = !expanded.has(key);
    projectList.setExpanded(current => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    if (opening && histories.cache[key] === undefined) void histories.load(workspaceId, PROJECT_THREADS_INITIAL);
  };

  return <div className="sb-peer-projects" aria-busy={busy}>
    {catalog.status === "offline" ? <p className="sb-peer-note">{t("shell.environmentDisconnectedHint")}</p> : null}
    {catalog.status === "loading" ? <p className="sb-peer-note" role="status">{t("common.loading")}</p> : null}
    {catalog.status === "error" ? <div className="sb-peer-note error" role="alert">
      <span>{catalog.error}</span>
      <button type="button" className="btn small outline" onClick={() => setRetry(value => value + 1)}>{t("common.retry")}</button>
    </div> : null}
    {catalog.status === "ready" && projects.length === 0 ? <p className="sb-peer-note">{t("shell.noProjects")}</p> : null}
    {projects.map(workspace => {
      const key = String(workspace.workspaceId);
      const open = expanded.has(key);
      const history = histories.cache[key];
      const page = history?.model?.entries ?? [];
      // Residents can be older than the catalog page; the activity hook resolves
      // those rows like the active environment, so a running session is visible.
      const entries = [
        ...page,
        ...activity.extra
          .filter(row => String(row.workspaceId) === key && row.entry.sessionId && !page.some(entry => entry.sessionId === row.entry.sessionId))
          .map(row => row.entry),
      ];
      const workspaceResidents = (residentRows ?? []).filter(resident => String(resident.workspaceId) === key);
      const runningCount = workspaceResidents.filter(resident => residentIsRunning(resident)).length;
      const waitingCount = workspaceResidents.filter(resident => resident.phase === "waiting").length;
      const rows = entries.map(entry => {
        const resident = residentForSession(residentRows, entry.sessionId);
        const running = residentIsRunning(resident);
        const wait = running ? undefined : waitKindFromResident(resident);
        const completed = !running && wait === undefined && entry.sessionId !== undefined && activity.ended.has(entry.sessionId);
        return { entry, running, wait, completed };
      }).sort((a, b) => (a.running ? 0 : a.completed ? 1 : 3) - (b.running ? 0 : b.completed ? 1 : 3));
      const total = history?.model?.total ?? 0;
      return <div className={`project peer-project${open ? " is-open" : ""}`} key={key}>
        <div
          className={`project-head-row${dragProjectId === key ? " is-dragging" : ""}${dropProjectId === key ? " is-drop-target" : ""}`}
          {...dragHandlers(key)}
        >
          <button
            type="button"
            className="project-head"
            aria-expanded={open}
            aria-current={workspace.workspaceId === activeWorkspaceId ? "page" : undefined}
            onClick={() => toggle(workspace.workspaceId)}
          >
            <span className="tw">
              <span className="tw-folder"><Icon name={open ? "folder-open" : "folder"} extra="sm" /></span>
              <span className="tw-chev"><Icon name={open ? "chevron-d" : "chevron-r"} extra="sm" /></span>
            </span>
            <span className="p-name ellipsis">{workspace.name}</span>
            <span className="project-flags">
              {runningCount > 0 ? <span className="chip green xs" aria-label={zh ? `运行 ${runningCount}` : `${runningCount} running`}>{runningCount}</span> : null}
              {waitingCount > 0 ? <span className="chip amber xs" aria-label={zh ? `等待 ${waitingCount}` : `${waitingCount} waiting`}>{waitingCount}</span> : null}
            </span>
          </button>
          <span className="p-grip" aria-hidden="true" title={t("shell.dragToReorder")}><Icon name="grip-dots" extra="sm" /></span>
          <span className="p-actions">
            <button type="button" className="icon-btn" data-tip={t("shell.newChatInProject")} aria-label={t("shell.newChatInProject")} disabled={busy} onClick={() => onNewChat(workspace.workspaceId)}>
              <Icon name="plus" extra="sm" />
            </button>
          </span>
        </div>
        {open ? <>
          {history?.status === "loading" && !entries.length ? <p className="sb-peer-note" role="status">{t("common.loading")}</p> : null}
          {history?.status === "error" ? <p className="sb-peer-note error">{history.error ?? t("history.catalogUnavailable")}</p> : null}
          {rows.map(({ entry, running, wait, completed }) => {
            const title = sidebarThreadTitle(entry, undefined, t("conversation.untitledSession"));
            return <div className={`thread-row peer-thread-row${wait ? " has-wait" : ""}${completed ? " has-completed" : ""}`} key={entry.historyId}>
              <button
                type="button"
                className="thread"
                aria-label={title}
                disabled={busy}
                onClick={() => onOpenThread(workspace.workspaceId, entry)}
              >
                <ThreadSpin running={running} />
                <span className="t-title"><span className="t-scroll">{title}</span></span>
                {wait || running || completed || !entry.lastActiveAt ? null : <span className="t-meta">{relativeTime(entry.lastActiveAt, zh)}</span>}
                {wait ? <ThreadWaitChip kind={wait} /> : completed ? <ThreadCompletedChip /> : null}
              </button>
            </div>;
          })}
          {entries.length < total ? (
            <button
              type="button"
              className="load-more"
              disabled={busy || history?.status === "loading"}
              onClick={() => void histories.loadMore(workspace.workspaceId)}
            >
              <Icon name="chevron-d" extra="sm" />
              <span>{t("common.expand")}</span>
              <span className="lm-count">{`+${Math.max(0, total - entries.length)}`}</span>
            </button>
          ) : null}
          {history?.status === "ready" && !entries.length ? <p className="sb-peer-note">{t("home.noRecentSessions")}</p> : null}
        </> : null}
      </div>;
    })}
  </div>;
}
