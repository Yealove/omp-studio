import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { SessionHistoryBranchSummary, SessionHistoryEntry, StudioClient } from "@omp-studio/client-contract";
import type { RemoteConnectionStatus } from "../../../desktop/src/remote/shared";
import { useConversationView } from "../conversationWorkspace/Context";
import { dragConversation } from "../conversationWorkspace/drag";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { useExecutionTarget } from "../workspaces/ExecutionTargets";
import { useMobileWeb } from "../mobileWeb/MobileWeb";
import { remoteConnectionPending } from "../workspaces/remoteStatus";
import type { UnifiedProjectItem } from "../workspaces/unifiedProjects";
import { sidebarThreadTitle } from "./provisionalThread";
import { ThreadSpin } from "./ThreadSpin";
import { ThreadTrailingSlot } from "./ThreadTrailingSlot";
import { relativeThreadTime, resolveThreadTrailingState } from "./threadTrailing";
import { residentForSession, residentIsRunning, type TargetLiveState } from "./threadRunning";
import { threadErrorFromLive } from "./threadError";
import { waitKindFromResident } from "./threadWait";
import { PROJECT_HISTORY_QUERY_MAX, type ProjectHistoryStore } from "./useProjectHistories";
import { forkTreeMemory, layoutForks } from "./forkTree";
import { ForkFoldButton, ForkMenuItems, forkArrival, forkBranch, renderForkForest } from "./ForkTreeRow";
import { SessionPathRow, type PathMenu } from "./SessionPathRow";
import { useSidebarActivity } from "./useSidebarActivity";
import { ThreadRowMenu } from "../workbench/menus";
import type { PathAction } from "../workbench/types";

export interface SidebarHistoryTargets {
  store(targetId: string | null): ProjectHistoryStore;
  readyClient(targetId: string | null): Promise<StudioClient>;
  toggle(item: UnifiedProjectItem): void;
  showMore(item: UnifiedProjectItem): void;
  open(item: UnifiedProjectItem, entry: SessionHistoryEntry, branch?: SessionHistoryBranchSummary, action?: PathAction): Promise<void>;
}

const NO_CLIENT = { query: async () => { throw new Error("Execution target unavailable"); } } as unknown as StudioClient;

export function TargetProjectHistory({ item, status, limit, targets, menu, live }: {
  menu: PathMenu;
  item: UnifiedProjectItem;
  status: RemoteConnectionStatus | undefined;
  limit: number;
  targets: SidebarHistoryTargets;
  live?: TargetLiveState | undefined;
}) {
  const { t, resolvedLanguage } = useI18n();
  const { connect } = useExecutionTarget();
  const touchShell = useMobileWeb();
  const mdi = useConversationView();
  const { targetId, workspaceId } = item;
  const connected = targetId === null || status?.state === "connected";
  const generation = targetId === null ? undefined : status?.generation ?? 0;
  const store = targets.store(targetId);
  const cached = useSyncExternalStore(store.subscribe, () => store.getProject(workspaceId));
  const history = cached?.generation === generation ? cached : undefined;
  const [connecting, setConnecting] = useState(false);
  const [connectFailed, setConnectFailed] = useState(false);
  const [opening, setOpening] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);

  const { readyClient } = targets;
  useEffect(() => {
    if (connected) void store.load(workspaceId, () => readyClient(targetId), limit, { generation });
  }, [connected, generation, limit, readyClient, store, targetId, workspaceId]);

  const memory = forkTreeMemory(false);
  const tree = useSyncExternalStore(memory.subscribe, memory.snapshot);
  // A reconnect invalidates in-flight ancestor reads even when the session ids repeat.
  const source = useCallback(() => readyClient(targetId), [readyClient, targetId, generation]);
  const residents = live?.residents;
  const expanded = useMemo(() => new Set([String(workspaceId)]), [workspaceId]);
  const histories = useMemo(() => connected && history ? { [workspaceId]: history } : undefined, [connected, history, workspaceId]);
  const activity = useSidebarActivity(live?.client ?? NO_CLIENT, residents, histories, expanded, false, []);

  if (!connected && targetId !== null) {
    const host = item.badge?.name ?? targetId;
    const pending = connecting || remoteConnectionPending(status);
    const message = pending ? t("sidebar.connectingForHistory", { host }) : t("sidebar.remoteHistoryOffline", { host });
    const reconnect = async () => {
      setConnectFailed(false);
      setConnecting(true);
      try { await connect(targetId); }
      catch { setConnectFailed(true); }
      finally { setConnecting(false); }
    };
    return <>
      <button type="button" className="sb-remote-offline-row" data-tip={message} disabled={pending} onClick={() => void reconnect()}>
        {pending ? <span className="spinner" aria-hidden="true" /> : <Icon name={item.targetKind === "wsl" ? "layers" : "server"} extra="sm" />}
        <span className="sb-remote-offline-copy">
          <span className="sb-remote-offline-status" aria-live="polite">{message}</span>
          {pending ? null : <span className="sb-remote-offline-action">{t("sidebar.connectForHistory")}</span>}
        </span>
      </button>
      {(connectFailed || status?.state === "failed") && !pending ? <p className="sb-history-feedback" role="alert">{t("sidebar.remoteHistoryConnectFailed", { host })}</p> : null}
    </>;
  }

  const entries = [
    ...(history?.model?.entries ?? []),
    ...activity.extra
      .filter(row => row.workspaceId === workspaceId && row.entry.sessionId && !(history?.model?.entries ?? []).some(entry => entry.sessionId === row.entry.sessionId))
      .map(row => row.entry),
  ];
  const residentOf = (entry: SessionHistoryEntry) => residentForSession(residents, entry.sessionId);
  const runningOf = (entry: SessionHistoryEntry) => residentIsRunning(residentOf(entry));
  const waitOf = (entry: SessionHistoryEntry) => runningOf(entry) ? undefined : waitKindFromResident(residentOf(entry));
  const completedOf = (entry: SessionHistoryEntry) => !runningOf(entry) && waitOf(entry) === undefined && entry.sessionId !== undefined && activity.ended.has(entry.sessionId);
  const erroredOf = (entry: SessionHistoryEntry) => !runningOf(entry) && waitOf(entry) === undefined && threadErrorFromLive({
    ...(entry.sessionId === undefined ? {} : { sessionId: entry.sessionId }),
    ...(residents === undefined ? {} : { residents }),
    ...(entry.lastTurnError === undefined ? {} : { persistedLastTurnError: entry.lastTurnError }),
  });
  const rankOf = (entry: SessionHistoryEntry) => runningOf(entry) ? 0 : completedOf(entry) ? 1 : erroredOf(entry) ? 1 : 3;
  entries.sort((a, b) => rankOf(a) - rankOf(b) || Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt));
  const forks = layoutForks(entries, {
    sessionIdOf: entry => entry.sessionId,
    listedSourceOf: entry => entry.parentSessionId ?? entry.forkedFromSessionId,
    pathsOf: entry => entry.branches,
    originOf: entry => entry.originLeafId,
    rankOf,
    isActive: () => false,
  }, tree, limit, targetId, workspaceId);
  const remaining = (history?.model?.total ?? 0) - forks.shown - forks.hidden;
  const titleOf = (entry: SessionHistoryEntry) => sidebarThreadTitle(entry, undefined, t("conversation.untitledSession"));
  const open = async (entry: SessionHistoryEntry, branch?: SessionHistoryBranchSummary, action?: PathAction) => {
    if (opening) return;
    setOpenFailed(false);
    setOpening(true);
    try { await targets.open(item, entry, branch, action); }
    catch { setOpenFailed(true); }
    finally { setOpening(false); }
  };
  const retry = () => { void store.load(workspaceId, () => readyClient(targetId), limit, { generation }); };
  return <>
    {renderForkForest(forks.rows, node => {
      const { item: entry, branch } = node;
      if (branch) return <SessionPathRow key={node.key} row={node} branch={branch} memory={memory}
        active={false} running={runningOf(entry)} menu={menu} onAction={action => void open(entry, branch.summary, action)} />;
      const title = titleOf(entry);
      const id = "target-thread:" + node.key;
      const hasMenu = !!node.source || node.forks > 0;
      const running = runningOf(entry);
      const wait = waitOf(entry);
      const errored = erroredOf(entry);
      const completed = completedOf(entry);
      const trailing = resolveThreadTrailingState({
        wait, running, completed,
        timeLabel: relativeThreadTime(entry.lastActiveAt, resolvedLanguage === "zh"),
      });
      return <div className="thread-row" key={entry.historyId} {...forkArrival(node, tree.arrived)}
        data-trailing-hover={hasMenu ? "reveal" : undefined}
        onContextMenu={hasMenu ? event => menu.open(event, id) : undefined}>
        <ForkFoldButton row={node} memory={memory} />
        <button type="button" className="thread" disabled={opening}
          aria-description={node.source ? t("sidebar.forkedFrom", { title: titleOf(node.source.item) }) : undefined}
          data-window-drag={mdi && !touchShell ? "" : undefined}
          onPointerDown={event => {
            if (mdi && !touchShell) dragConversation(event, mdi.store, { ref: { targetId, workspaceId, sessionId: entry.sessionId, threadId: entry.threadId, historyId: entry.historyId }, title }, resolvedLanguage === "zh");
          }}
          onClick={() => void open(entry)}>
          <ThreadSpin running={running} errored={errored} branch={forkBranch(node)} />
          <span className="t-title">
            {entry.pinned ? <span className="t-pin" role="img" aria-label={t("history.pinned")}><Icon name="pin" extra="sm" /></span> : null}
            <span className="t-scroll">{title}</span>
          </span>
          <ThreadTrailingSlot state={trailing} />
        </button>
        {hasMenu ? <span className="t-actions">
          <ThreadRowMenu id={id} openId={menu.openId} onToggle={menu.toggle} contextPoint={menu.openId === id ? menu.point : null}
            menu={<ForkMenuItems row={node} titleOf={titleOf} memory={memory} standalone
              run={action => { menu.toggle(null); action(); }} />} />
        </span> : null}
      </div>;
    })}
    {remaining > 0 && limit < PROJECT_HISTORY_QUERY_MAX && history?.status !== "error" ? (
      <button type="button" className="load-more" disabled={history?.status === "loading"} onClick={() => targets.showMore(item)}>
        <Icon name="chevron-d" extra="sm" /><span>{t("common.expand")}</span><span className="lm-count">{`+${remaining}`}</span>
      </button>
    ) : null}
    {history?.status === "error" ? <div className="sb-history-feedback" role="alert">
      {t("history.catalogUnavailable")}
      <button type="button" className="btn small outline" onClick={retry}>{t("common.retry")}</button>
    </div> : null}
    {openFailed ? <p className="sb-history-feedback" role="alert">{t("sidebar.openTargetHistoryFailed")}</p> : null}
    {entries.length === 0 && history?.status !== "error" ? <p className="sb-history-feedback" role="status">
      {history?.status === "ready" ? t("home.noRecentSessions") : t("common.loading")}
    </p> : null}
  </>;
}
