import { useEffect, useMemo, useState } from "react";
import type { SessionHistoryEntry, StudioClient, WorkspaceId, WorkspaceListReadModel } from "@omp-studio/client-contract";
import type { RemoteTargetKind } from "../../../desktop/src/remote/shared";
import type { ConversationWorkspaceStore } from "../conversationWorkspace/store";
import { hostErrorMessage } from "../hostError";
import { useI18n } from "../i18n";
import { Icon, type IconName } from "../icons";
import { usePreviewMode } from "../preview/PreviewContext";
import { PROJECT_THREADS_INITIAL } from "../workbench/sessionSelection";
import { useExecutionTarget, useOptionalExecutionTargets } from "../workspaces/ExecutionTargets";
import { executionTargetLabel } from "../workspaces/remoteStatus";
import { sidebarProjectOrder } from "./projectOrder";
import { sidebarThreadTitle } from "./provisionalThread";
import { relativeTime } from "./relativeTime";
import { useProjectHistories } from "./useProjectHistories";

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
  return useMemo(() => {
    if (preview) return [];
    const rows: SidebarEnvironment[] = [{ id: null, kind: "local", name: zh ? "此计算机" : "This computer", connected: true }];
    for (const profile of inventory.profiles) {
      const connected = inventory.statuses.find(status => status.id === profile.id)?.state === "connected";
      rows.push({ id: profile.id, kind: profile.kind ?? "ssh", name: profile.name, connected });
    }
    return rows;
  }, [inventory, preview, zh]);
}

export function EnvironmentGroupHead({
  env,
  active = false,
  busy = false,
  onActivate,
}: {
  env: SidebarEnvironment;
  active?: boolean;
  busy?: boolean;
  onActivate?: () => void;
}) {
  const { t } = useI18n();
  const body = <>
    <span className="sb-env-group-icon"><Icon name={ICONS[env.kind]} extra="sm" /><span className={`dot ${env.connected ? "green" : "red"}`} aria-hidden="true" /></span>
    <span className="sb-env-group-name" title={executionTargetLabel(env.kind, env.name)}>{executionTargetLabel(env.kind, env.name)}</span>
    {active ? <span className="sb-env-group-tag">{t("common.current")}</span> : <Icon name="chevron-r" extra="sm" />}
  </>;
  return onActivate === undefined
    ? <div className="sb-env-group-head is-active">{body}</div>
    : <button type="button" className="sb-env-group-head is-peer" aria-busy={busy} disabled={busy} onClick={onActivate}>{body}</button>;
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
  const [catalog, setCatalog] = useState<CatalogState>(() => {
    if (!env.connected) return { status: "offline" };
    const cached = store?.catalog(env.id);
    return cached ? { status: "ready", model: cached } : { status: "loading" };
  });
  const [retry, setRetry] = useState(0);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());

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

  const projects = sidebarProjectOrder(catalog.status === "ready" ? catalog.model : undefined);
  const activeWorkspaceId = catalog.status === "ready" ? catalog.model.activeWorkspaceId : undefined;
  const zh = resolvedLanguage === "zh";
  const toggle = (workspaceId: WorkspaceId) => {
    const key = String(workspaceId);
    const opening = !expanded.has(key);
    setExpanded(current => {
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
      const entries = history?.model?.entries ?? [];
      return <div className={`project peer-project${open ? " is-open" : ""}`} key={key}>
        <div className="project-head-row">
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
          </button>
          <span className="p-actions">
            <button type="button" className="icon-btn" data-tip={t("shell.newChatInProject")} aria-label={t("shell.newChatInProject")} disabled={busy} onClick={() => onNewChat(workspace.workspaceId)}>
              <Icon name="plus" extra="sm" />
            </button>
          </span>
        </div>
        {open ? <>
          {history?.status === "loading" && !entries.length ? <p className="sb-peer-note" role="status">{t("common.loading")}</p> : null}
          {history?.status === "error" ? <p className="sb-peer-note error">{history.error ?? t("history.catalogUnavailable")}</p> : null}
          {entries.map(entry => <div className="thread-row peer-thread-row" key={entry.historyId}>
            <button
              type="button"
              className="thread"
              aria-label={sidebarThreadTitle(entry, undefined, t("conversation.untitledSession"))}
              disabled={busy}
              onClick={() => onOpenThread(workspace.workspaceId, entry)}
            >
              <span className="t-title"><span className="t-scroll">{sidebarThreadTitle(entry, undefined, t("conversation.untitledSession"))}</span></span>
              {entry.lastActiveAt ? <span className="t-meta">{relativeTime(entry.lastActiveAt, zh)}</span> : null}
            </button>
          </div>)}
          {history?.status === "ready" && !entries.length ? <p className="sb-peer-note">{t("home.noRecentSessions")}</p> : null}
        </> : null}
      </div>;
    })}
  </div>;
}
