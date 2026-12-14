import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent, type ReactNode } from "react";
import type { ResidentSessionRow, StudioClient } from "@omp-studio/client-contract";
import type { RemoteTargetKind } from "../../../desktop/src/remote/shared";
import { useI18n } from "../i18n";
import { Icon, type IconName } from "../icons";
import { usePreviewMode } from "../preview/PreviewContext";
import type { ClientStateSource } from "../workbench/types";
import { useExecutionTarget, useOptionalExecutionTargets } from "../workspaces/ExecutionTargets";
import { executionTargetLabel } from "../workspaces/remoteStatus";
import type { UnifiedProjectItem } from "../workspaces/unifiedProjects";
import { applyStoredOrder, environmentOrderStore, useEnvironmentOrder } from "./orderMemory";
import { type TargetLiveState } from "./threadRunning";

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

const NOOP = () => {};

/**
 * Live resident roster for one sidebar environment. Selecting a target client
 * opens its event stream; its reducer state then carries `entities.residents`
 * exactly like the active environment, so peer threads get the same markers.
 */
export function useTargetLiveState(targetId: string | null, connected: boolean): TargetLiveState {
  const registry = useOptionalExecutionTargets();
  const registryRef = useRef(registry);
  registryRef.current = registry;
  const [client, setClient] = useState<StudioClient>();
  useEffect(() => {
    setClient(undefined);
    if (!connected) return;
    let live = true;
    void registryRef.current?.readyClient(targetId).then(
      value => { if (live) setClient(value); },
      () => { if (live) setClient(undefined); },
    );
    return () => { live = false; };
  }, [connected, targetId]);
  const source = client as ClientStateSource | undefined;
  const subscribe = useCallback((listener: () => void) => source?.onState?.(listener) ?? NOOP, [source]);
  const read = useCallback(() => source?.getState?.(), [source]);
  const state = useSyncExternalStore(subscribe, read);
  const residents: ReadonlyArray<ResidentSessionRow> | undefined = state?.entities.residents?.residents;
  return { ...(client ? { client } : {}), ...(residents ? { residents } : {}) };
}

/** One environment's projects share a single live-state subscription. */
export function EnvironmentProjectGroup({ env, items, renderProject }: {
  env: SidebarEnvironment;
  items: ReadonlyArray<UnifiedProjectItem>;
  renderProject: (item: UnifiedProjectItem, live: TargetLiveState) => ReactNode;
}) {
  const live = useTargetLiveState(env.id, env.connected);
  return <>{items.map(item => renderProject(item, live))}</>;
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
