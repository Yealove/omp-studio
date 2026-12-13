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
import { ThreadSpin } from "./ThreadSpin";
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

