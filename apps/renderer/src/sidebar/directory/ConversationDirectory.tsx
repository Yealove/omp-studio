import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent as ReactDragEvent, type PointerEvent } from "react";
import { CHAT_WORKSPACE_ID } from "@omp-studio/client-contract";
import { sessionComposerDraftBook } from "../../composer/draftStore";
import { dragConversation } from "../../conversationWorkspace/drag";
import { prefetchConversationPage } from "../../conversationWorkspace/projectReads";
import { useConversationView } from "../../conversationWorkspace/Context";
import { useShellProps } from "../../conversationWorkspace/shellBridge";
import { hostErrorMessage } from "../../hostError";
import type { SidebarDirectory } from "../../conversationWorkspace/useDirectory";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import { motionMs } from "../../motion";
import { sessionSwitchPerformance } from "../../sessionSwitchPerformance";
import { EnvironmentGroupHead, useSidebarEnvironments, type SidebarEnvironment } from "../EnvironmentProjects";
import { applyStoredOrder, environmentOrderStore, moveVisibleId, projectOrderStore, SIDEBAR_ENVIRONMENT_DRAG_TYPE, SIDEBAR_PROJECT_DRAG_TYPE } from "../orderMemory";
import { useExecutionTarget } from "../../workspaces/ExecutionTargets";
import { SessionPathRow } from "../SessionPathRow";
import { ConversationDirectoryHub } from "./directoryHub";
import { ConversationThreadRow, DirectoryClock } from "./ConversationThreadRow";
import { DirectoryRowMenu } from "./DirectoryRowMenu";
import { DirectoryTitles } from "./DirectoryTitles";
import { OfflineBannerRow } from "./OfflineBannerRow";
import { ProjectHeaderRow } from "./ProjectHeaderRow";
import { BranchLines, indent } from "./RowControls";
import { DIRECTORY_ROW_HEIGHT, useDirectoryRows } from "./useDirectoryRows";
import type { ProjectDirectoryStore } from "./projectStore";
import type { DirectoryBodyRow, FlatDirectoryItem, ProjectHeaderRow as Header, UnifiedConversationRow } from "./types";
import type { DirectoryActions, DirectoryEvents, MenuAnchor } from "./view";

type Feedback = { key: string; message: "openTargetHistoryFailed" | "remoteHistoryConnectFailed" | "actionFailed" };
type Props = { directory: SidebarDirectory; actions: DirectoryActions };

function wireKeys(row?: DirectoryBodyRow) {
  return new Set(row ? [...row.wireColumns.map(column => column.key), row.rowKey] : []);
}

function highlight(root: HTMLElement, attribute: string, keys: ReadonlySet<string>) {
  for (const line of root.querySelectorAll<HTMLElement>("[data-wire-key]")) {
    line.toggleAttribute(attribute, keys.has(line.dataset.wireKey!));
  }
}

type ProjectBlock = { readonly header: Header; readonly targetKey: string; readonly items: FlatDirectoryItem[] };
type LayoutItem = FlatDirectoryItem | { readonly kind: "section"; readonly rowKey: "projects" } | { readonly kind: "no-projects"; readonly rowKey: "no-projects" };

/** Split a flat row stream into project blocks while leaving chat ahead of environments. */
function projectBlocks(rows: readonly FlatDirectoryItem[]) {
  const chat: ProjectBlock[] = [], blocks: ProjectBlock[] = [];
  let current: ProjectBlock | undefined;
  for (const row of rows) {
    if (row.kind === "project-head") {
      current = { header: row, targetKey: row.targetId ?? "local", items: [row] };
      if (row.workspaceId === CHAT_WORKSPACE_ID) chat.push(current); else blocks.push(current);
    } else if (current) current.items.push(row);
  }
  return { chat, blocks };
}

export const ConversationDirectory = memo(function ConversationDirectory({ directory, actions }: Props) {
  useLayoutEffect(() => { sessionSwitchPerformance.mark("directory.commit"); });
  const { t, resolvedLanguage } = useI18n();
  const real = directory instanceof ConversationDirectoryHub ? directory : undefined;
  const list = useRef<HTMLDivElement>(null);
  const baseRows = useSyncExternalStore(directory.subscribe, directory.getRows);
  const executionTarget = useExecutionTarget();
  const conversationView = useConversationView();
  const environments = useSidebarEnvironments();
  const activeEnvironmentKey = executionTarget.id ?? "local";
  const environmentKeys = useMemo(() => environments.map(env => env.id ?? "local"), [environments]);
  const environmentKeyToken = environmentKeys.join("\u0000");
  const [orderRevision, setOrderRevision] = useState(0);
  useEffect(() => {
    if (!real || !environmentKeyToken) return;
    const offs = environmentKeyToken.split("\u0000").map(key => projectOrderStore(key).subscribe(() => setOrderRevision(value => value + 1)));
    return () => { for (const off of offs) off(); };
  }, [real, environmentKeyToken]);
  const grouped = !!real && environments.length > 1;
  const rows = useMemo<readonly FlatDirectoryItem[]>(() => {
    if (!real) return baseRows;
    const { chat, blocks } = projectBlocks(baseRows);
    const byTarget = new Map<string, ProjectBlock[]>();
    for (const block of blocks) {
      const list = byTarget.get(block.targetKey);
      if (list) list.push(block); else byTarget.set(block.targetKey, [block]);
    }
    const ordered = (key: string) => applyStoredOrder(byTarget.get(key) ?? [], projectOrderStore(key).snapshot(),
      block => String(block.header.workspaceId));
    const out: FlatDirectoryItem[] = chat.flatMap(block => block.items);
    const included = new Set<string>();
    for (const env of environments) {
      const key = env.id ?? "local";
      included.add(key);
      const list = ordered(key);
      if (grouped) {
        if (!list.length && key !== activeEnvironmentKey) continue;
        out.push({ kind: "env-head", rowKey: `env:${key}`, targetId: env.id, targetKind: env.kind, name: env.name, connected: env.connected, active: key === activeEnvironmentKey });
      }
      for (const block of list) out.push(...block.items);
    }
    for (const key of byTarget.keys()) if (!included.has(key)) for (const block of ordered(key)) out.push(...block.items);
    void orderRevision;
    return out;
  }, [baseRows, real, environments, grouped, activeEnvironmentKey, orderRevision]);
  const time = useSyncExternalStore(directory.subscribeClock, directory.getTime);
  const { memory } = directory;
  const arrived = useSyncExternalStore(memory.subscribe, () => memory.snapshot().arrived);
  const [menu, setMenu] = useState<MenuAnchor>();
  const close = useCallback(() => setMenu(undefined), []);
  const [previewPath, setPreviewPath] = useState<string>();
  const [previewSize, setPreviewSize] = useState<{ key: string; height: number }>();
  const previewNode = useRef<HTMLDivElement | null>(null);
  const [focused, setFocused] = useState<string>();
  const [dragging, setDragging] = useState<string>();
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<Feedback>();
  const [peerBusy, setPeerBusy] = useState<string | null>(null);
  const [peerError, setPeerError] = useState("");
  const [draggingEnv, setDraggingEnv] = useState<string>();
  const [draggingProject, setDraggingProject] = useState<{ readonly targetKey: string; readonly workspaceId: string }>();
  const [dropTarget, setDropTarget] = useState<string>();
  const request = useRef(0);
  const cancelPress = useRef<(() => void) | undefined>(undefined);
  const hovered = useRef<string | undefined>(undefined);
  const { layout, visible, virtual, beginToggle, markScrolling, offset } = useDirectoryRows(list, rows, {
    focused, menu: menu?.target.rowKey, dragging, previewPath,
    previewHeight: previewPath !== undefined && previewSize?.key === previewPath ? previewSize.height : undefined,
    error: error?.key, arrived,
  }, actions.workspace?.sidebarScrollTop ?? 0);

  useEffect(() => () => {
    request.current++;
    cancelPress.current?.();
  }, [directory]);
  useEffect(() => {
    if (!arrived) return;
    const timer = window.setTimeout(() => memory.settle(arrived), motionMs("flash"));
    return () => window.clearTimeout(timer);
  }, [memory, arrived]);

  const wireHover = (key?: string) => {
    const index = key === undefined ? undefined : layout.indices.get(key);
    const row = index === undefined ? undefined : layout.items[index];
    hovered.current = key;
    highlight(list.current!, "data-wire-hot", wireKeys(row?.kind === "thread" || row?.kind === "path" ? row : undefined));
  };
  useLayoutEffect(() => {
    if (!previewPath) {
      setPreviewSize(undefined);
      return;
    }
    const node = previewNode.current;
    if (!node) return;
    const measure = () => {
      const height = Math.ceil(node.getBoundingClientRect().height);
      if (height > DIRECTORY_ROW_HEIGHT) {
        setPreviewSize(current =>
          current?.key === previewPath && current.height === height ? current : { key: previewPath, height },
        );
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [previewPath, resolvedLanguage, rows, visible, error?.key]);
  useLayoutEffect(() => {
    const keys = new Set<string>();
    for (const project of directory.getSnapshot()) for (const key of project.activeWireKeys) keys.add(key);
    highlight(list.current!, "data-wire-active", keys);
    if (hovered.current) wireHover(hovered.current);
  }, [directory, visible, rows]);

  const anchorRow = menu && directory.getProject(menu.target.targetId, menu.target.workspaceId)?.getRow(menu.target.rowKey);
  const menuRow = menu && anchorRow && "capabilities" in anchorRow && anchorRow.capabilities === menu.target.capabilities
    && anchorRow.sessionId === menu.target.sessionId && anchorRow.historyId === menu.target.historyId
    && anchorRow.threadId === menu.target.threadId && anchorRow.draftId === menu.target.draftId
    && (anchorRow.kind !== "thread" || anchorRow.lifecycle !== "Archiving") ? anchorRow : undefined;
  useLayoutEffect(() => {
    if (menu && !menuRow) close();
    if (focused && !layout.indices.has(focused)) setFocused(undefined);
    if (previewPath && !layout.indices.has(previewPath)) setPreviewPath(undefined);
    if (error && !layout.indices.has(error.key)) setError(undefined);
  }, [menu, menuRow, close, focused, previewPath, error, layout]);

  const perform = (key: string, work: () => void | Promise<unknown>, message: Feedback["message"], busy: boolean) => {
    const current = ++request.current;
    setError(undefined);
    setPending(busy ? key : undefined);
    const failed = () => { if (current === request.current) setError({ key, message }); };
    try {
      const result = work();
      if (result) void result.catch(failed).finally(() => { if (current === request.current) setPending(undefined); });
      else setPending(undefined);
    } catch { failed(); setPending(undefined); }
  };
  const reconnect = (header: Header, key: string) => {
    if (!real || header.targetId === null) return;
    const id = header.targetId;
    perform(key, () => real.reconnect(id), "remoteHistoryConnectFailed", true);
  };
  const events = useShellProps<DirectoryEvents>({
    invoke(action, target) {
      close();
      setPreviewPath(undefined);
      const opening = action === "open" || action === "switch";
      const cached = target.capabilities.connection !== "connected";
      if (opening && !cached && target.sessionId) directory.markViewed({ ...target, sessionId: target.sessionId });
      perform(target.rowKey, () => actions.run(action, target),
        opening ? "openTargetHistoryFailed" : "actionFailed", cached || (opening && !!target.targetId));
    },
    menu(event, target) {
      event.preventDefault();
      const pointer = event.type === "contextmenu";
      const trigger = event.currentTarget;
      const point = pointer && (event.clientX || event.clientY) ? { x: event.clientX, y: event.clientY } : null;
      setMenu(current => !pointer && current?.target.rowKey === target.rowKey ? undefined : { target, trigger, point });
    },
    toggle(header) {
      const project = directory.getProject(header.targetId, header.workspaceId)!;
      beginToggle(header);
      directory.toggle(project);
    },
    fold(row) {
      if (row.foldKey) memory.toggleFolded(row.foldKey, row.folded);
    },
    previewPath: setPreviewPath,
    press(event, row) {
      if (event.button !== 0) return;
      cancelPress.current?.();
      const { workspace } = actions;
      const { targetId, workspaceId, sessionId, threadId, historyId, draftId, sessionKind, title } = row;
      const client = real?.getTarget(targetId)?.client;
      const controller = new AbortController();
      const owner = event.currentTarget.ownerDocument.defaultView!;
      const { clientX, clientY } = event;
      const finish = () => {
        controller.abort();
        owner.removeEventListener("pointercancel", finish);
        owner.removeEventListener("pointerup", finish);
        owner.removeEventListener("blur", finish);
        owner.removeEventListener("pointermove", move);
        owner.removeEventListener("keydown", escape);
        setDragging(undefined);
        cancelPress.current = undefined;
      };
      const escape = (e: KeyboardEvent) => { if (e.key === "Escape") finish(); };
      const move = (e: globalThis.PointerEvent) => {
        if (Math.hypot(e.clientX - clientX, e.clientY - clientY) < 6) return;
        controller.abort();
        owner.removeEventListener("pointermove", move);
      };
      cancelPress.current = finish;
      owner.addEventListener("pointercancel", finish);
      owner.addEventListener("pointerup", finish);
      owner.addEventListener("blur", finish);
      owner.addEventListener("pointermove", move);
      owner.addEventListener("keydown", escape);
      if (client && sessionId && row.lifecycle === "Persisted") prefetchConversationPage(client, workspaceId, sessionId, controller.signal);
      if (!workspace) return;
      setDragging(row.rowKey);
      const draft = draftId && sessionComposerDraftBook(real ? targetId : null, !real).getRecord(draftId);
      const ref = { targetId: real ? targetId : null, workspaceId, sessionKind,
        ...(draft && row.lifecycle === "Draft" ? { draftId, noContextFiles: draft.noContextFiles, chatSystemPrompt: draft.chatSystemPrompt } : {}),
        ...(real ? { sessionId, threadId, historyId } : { previewProjectId: workspaceId, previewThreadId: threadId ?? "t0" }) };
      dragConversation(event, workspace, { ref, title }, resolvedLanguage === "zh");
    },
  });

  const activateEnvironment = (env: SidebarEnvironment) => {
    const key = env.id ?? "local";
    if (peerBusy !== null) return;
    setPeerBusy(key);
    setPeerError("");
    void (async () => {
      try {
        if (!env.connected) {
          if (env.id === null) return;
          await executionTarget.connect(env.id);
        }
        if (conversationView?.store.focusTarget(env.id)) return;
        await executionTarget.select(env.id);
      } catch (cause) {
        setPeerError(hostErrorMessage(cause, t("shell.switchEnvironmentFailed")));
      } finally {
        setPeerBusy(null);
      }
    })();
  };
  const startEnvironmentDrag = (event: ReactDragEvent<HTMLElement>, key: string) => {
    event.dataTransfer?.setData(SIDEBAR_ENVIRONMENT_DRAG_TYPE, key);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    setDraggingEnv(key);
    setDraggingProject(undefined);
  };
  const startProjectDrag = (event: ReactDragEvent<HTMLElement>, targetKey: string, workspaceId: string) => {
    event.dataTransfer?.setData(SIDEBAR_PROJECT_DRAG_TYPE, `${targetKey}\u0000${workspaceId}`);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    setDraggingProject({ targetKey, workspaceId });
    setDraggingEnv(undefined);
  };
  const dragOverRow = (event: ReactDragEvent<HTMLDivElement>, row: LayoutItem) => {
    if (row.kind === "env-head" && draggingEnv && grouped) {
      event.preventDefault();
      setDropTarget(`env:${row.targetId ?? "local"}`);
    } else if (row.kind === "project-head" && draggingProject && (row.targetId ?? "local") === draggingProject.targetKey) {
      event.preventDefault();
      setDropTarget(row.rowKey);
    }
  };
  const dropOnRow = (event: ReactDragEvent<HTMLDivElement>, row: LayoutItem) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const after = event.clientY > rect.top + rect.height / 2;
    if (row.kind === "env-head" && draggingEnv) {
      event.preventDefault();
      const key = row.targetId ?? "local";
      if (draggingEnv !== key && environmentKeys.includes(draggingEnv) && environmentKeys.includes(key)) {
        environmentOrderStore().set(moveVisibleId(environmentKeys, draggingEnv, key, after));
      }
      setDraggingEnv(undefined);
      setDropTarget(undefined);
    } else if (row.kind === "project-head" && draggingProject && (row.targetId ?? "local") === draggingProject.targetKey) {
      event.preventDefault();
      const ids = rows.filter(item => item.kind === "project-head" && (item.targetId ?? "local") === draggingProject.targetKey
        && item.workspaceId !== CHAT_WORKSPACE_ID).map(item => String(item.workspaceId));
      const targetId = String(row.workspaceId);
      if (ids.includes(draggingProject.workspaceId) && ids.includes(targetId)) {
        projectOrderStore(draggingProject.targetKey).set(moveVisibleId(ids, draggingProject.workspaceId, targetId, after));
      }
      setDraggingProject(undefined);
      setDropTarget(undefined);
    }
  };
  const finishDrag = () => {
    setDraggingEnv(undefined);
    setDraggingProject(undefined);
    setDropTarget(undefined);
  };
  const over = (event: PointerEvent<HTMLDivElement>) => {
    const key = (event.target as HTMLElement).closest<HTMLElement>("[data-dir-key]")?.dataset.dirKey;
    if (hovered.current !== key) wireHover(key);
  };
  const inspections = new Map<ProjectDirectoryStore, UnifiedConversationRow[]>();
  const content = visible.map(({ index, start, size, key }) => {
    const row = layout.items[index]!;
    const body = row.kind === "path" || row.kind === "thread" ? row : undefined;
    const store = row.kind !== "env-head" && "workspaceId" in row ? directory.getProject(row.targetId, row.workspaceId)! : undefined;
    const snapshot = store?.getSnapshot();
    const header = snapshot?.headerRow;
    const menuOpen = menuRow?.rowKey === key;
    const pendingHere = pending === key;
    const failed = error?.key === key;
    const chat = header?.workspaceId === CHAT_WORKSPACE_ID;
    if (real && store && row.kind === "thread" && row.sessionId && row.capabilities.connection === "connected"
      && virtual.range && index >= virtual.range.startIndex && index <= virtual.range.endIndex) {
      const group = inspections.get(store) ?? [];
      group.push(row);
      inspections.set(store, group);
    }
    function renderItem() {
      switch (row.kind) {
        case "section":
          return <div className="sb-section-head"><h2 id="sbProjectsTitle">{t("shell.projectAndChat")}</h2>
            <div className="sb-head-actions"><button className="icon-btn" type="button" data-tip={t("nav.createProject")}
              aria-label={t("nav.createProject")} onClick={actions.createProject}><Icon name="plus" extra="sm" /></button></div></div>;
        case "no-projects":
          return <div className="directory-empty"><p>{t(actions.loading ? "common.loading" : "home.noRecentProjects")}</p>
            {!actions.loading && <button type="button" className="btn small outline" onClick={actions.pickProject}>
              <Icon name="folder-open" extra="sm" />{t("home.openLocalFolder")}</button>}</div>;
        case "env-head": {
          const env: SidebarEnvironment = { id: row.targetId, kind: row.targetKind, name: row.name, connected: row.connected };
          return <EnvironmentGroupHead env={env} active={row.active} busy={peerBusy === (row.targetId ?? "local")} draggable={grouped}
            onDragStart={event => startEnvironmentDrag(event, row.targetId ?? "local")} onDragEnd={finishDrag}
            {...(row.active ? {} : { onActivate: () => activateEnvironment(env) })} />;
        }
        case "project-head":
          return <ProjectHeaderRow row={row} events={events} running={snapshot!.runningCount} waiting={snapshot!.waitingCount}
            menuOpen={menuOpen} pending={pendingHere} />;
        case "thread":
          return <ConversationThreadRow store={store!} rowKey={row.rowKey} events={events} pending={pendingHere} menuOpen={menuOpen}
            arrived={!!arrived && row.foldKey === arrived} draggable={!!actions.workspace} />;
        case "path":
          return <SessionPathRow row={row} expanded={row.rowKey === previewPath} events={events} menuOpen={menuOpen} />;
        case "offline":
          return <OfflineBannerRow header={header!} pending={pendingHere} onConnect={() => row.connection === "offline-cached"
            ? events.invoke("open", header!) : reconnect(header!, row.rowKey)} />;
        case "more":
          return <button type="button" className="load-more" onClick={() => directory.loadMore(store!)}
            aria-label={t("sidebar.expandMoreLabel", { count: row.remainingFamilies })}>
            <Icon name="chevron-d" extra="sm" /><span>{t("sidebar.expandMore")}</span>
            <span className="lm-count">+{row.remainingFamilies}</span>
          </button>;
        case "status":
          if (row.status === "error") return <div className="sb-history-feedback" role="alert">{t("history.catalogUnavailable")}
            <button type="button" className="btn small outline" onClick={() => void real?.getTarget(row.targetId)?.reconcile(row.workspaceId)}>
              {t("common.retry")}</button></div>;
          return <div className="directory-empty">{t(row.status === "loading" ? "common.loading"
            : row.status === "unavailable" ? "sidebar.projectUnavailable" : "home.noRecentSessions")}</div>;
      }
    }
    const expandedPreview = row.kind === "path" && row.rowKey === previewPath;
    const projectDraggable = row.kind === "project-head" && !!real && row.workspaceId !== CHAT_WORKSPACE_ID;
    const draggable = row.kind === "env-head" ? undefined : projectDraggable || undefined;
    return <div key={key} data-dir-index={index} data-dir-key={key} data-kind={row.kind}
      data-preview-expanded={expandedPreview ? "" : undefined}
      data-workspace={header?.workspaceId} data-host={header?.targetId ?? undefined} data-chat={chat || undefined}
      data-drop-target={dropTarget === key ? "" : undefined}
      draggable={draggable}
      onDragStart={row.kind === "project-head" && projectDraggable ? event => startProjectDrag(event, row.targetId ?? "local", String(row.workspaceId)) : undefined}
      onDragOver={event => dragOverRow(event, row)}
      onDrop={event => dropOnRow(event, row)}
      onDragEnd={finishDrag}
      className="directory-item" style={{
        transform: `translateY(${start}px)`,
        height: size,
        paddingInlineStart: body ? indent(body.depth) : undefined,
      }}>
      {body && <BranchLines row={body} />}
      {row.kind === "path" ? <div className="directory-path-body" ref={expandedPreview ? previewNode : undefined}>
        {renderItem()}
        {failed && <p className="sb-history-feedback" role="alert">{t(`sidebar.${error.message}`, { host: header?.project.badge?.name ?? "" })}</p>}
      </div> : <>
        {renderItem()}
        {failed && <p className="sb-history-feedback" role="alert">{t(`sidebar.${error.message}`, { host: header?.project.badge?.name ?? "" })}</p>}
      </>}
    </div>;
  });

  const chatEnd = visible.findIndex(({ index }) => {
    const item = layout.items[index]!;
    return !("workspaceId" in item) || item.workspaceId !== CHAT_WORKSPACE_ID;
  });
  const chatCount = chatEnd < 0 ? content.length : chatEnd;
  return <DirectoryClock.Provider value={time}>
    <div className={`sb-scroll${grouped ? " has-env-groups" : ""}`} id="projectList" ref={list} onPointerOver={over} onPointerLeave={() => wireHover()}
      onWheel={markScrolling} onTouchMove={markScrolling}
      onPointerDownCapture={event => { if (event.target === event.currentTarget) markScrolling(); }}
      onKeyDownCapture={event => { if (["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown"].includes(event.key)) markScrolling(); }}
      onFocusCapture={event => setFocused(event.target.closest<HTMLElement>("[data-dir-key]")?.dataset.dirKey)}
      onBlurCapture={() => setFocused(undefined)}
      onScroll={event => {
        const element = event.currentTarget, top = element.scrollTop;
        offset.current = top;
        if (actions.workspace) actions.workspace.sidebarScrollTop = top;
        if (top < parseFloat(element.style.getPropertyValue("--sb-scroll-floor"))) element.style.setProperty("--sb-scroll-floor", `${top}px`);
      }}>
      <div className="sb-directory" style={{ height: virtual.getTotalSize() }}>
        {peerError ? <div className="sb-env-error" role="alert">{peerError}</div> : null}
        {rows[0]?.workspaceId === CHAT_WORKSPACE_ID && <section id="chatSection" aria-label={t("pureChat.group")}>
          {content.slice(0, chatCount)}
        </section>}
        <section aria-label={t("shell.projectAndChat")}>{content.slice(chatCount)}</section>
      </div>
    </div>
    {[...inspections].map(([store, rows]) => {
      const client = real?.getTarget(store.targetId)?.client;
      return client && <DirectoryTitles key={store.getSnapshot().headerRow.rowKey} store={store} client={client} rows={rows} />;
    })}
    {menu && menuRow && <DirectoryRowMenu anchor={menu} row={menuRow} events={events} memory={memory}
      anchorStart={layout.positions[layout.indices.get(menuRow.rowKey)!]!.start}
      actions={actions} marks={!!directory.getProject(menuRow.targetId, menuRow.workspaceId)?.getSnapshot().headerRow.demoLabel} close={close} />}
  </DirectoryClock.Provider>;
});
