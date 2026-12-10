import { useEffect, useRef, useState } from "react";
import { Icon, type IconName } from "../icons";
import { useI18n } from "../i18n";
import { MenuItem } from "../menus";
import { useConversationView } from "../conversationWorkspace/Context";
import { usePreviewMode } from "../preview/PreviewContext";
import { PREVIEW_SSH_TARGETS } from "../preview/fixtures";
import { useExecutionTarget, useTargetMemory } from "../workspaces/ExecutionTargets";
import { applyStoredOrder, useEnvironmentOrder } from "./orderMemory";
import { executionTargetLabel, remoteStatusLabel } from "../workspaces/remoteStatus";
import type { RemoteConnectionStatus, RemoteTargetKind } from "../../../desktop/src/remote/shared";

type EnvironmentRow = {
  id: string | null;
  kind: RemoteTargetKind | "local";
  name: string;
  status?: RemoteConnectionStatus | undefined;
  demo?: boolean;
};

const ICONS: Record<RemoteTargetKind | "local", IconName> = { local: "monitor", ssh: "server", wsl: "terminal", container: "box" };

/** 连接状态色：本地恒为就绪；远端按连接状态取同一套状态词汇。 */
function toneOf(status: RemoteConnectionStatus | undefined): string {
  if (status?.operation) return "amber pulse";
  switch (status?.state) {
    case "connected": return "green";
    case "failed": return "red";
    case "connecting":
    case "awaiting-approval":
    case "recovering":
    case "synchronizing": return "amber pulse";
    default: return "amber";
  }
}

/**
 * 侧栏顶部环境切换条。
 *
 * 环境（执行位置）在文档模型里是会话文档的属性：每个窗口绑定一个 target。
 * 这里只负责“把用户送到该环境”：已有该环境的会话文档就聚焦它；没有就
 * 通过文档 scope 的 select 在该环境新开草稿（ExecutionTargetScope 会把
 * select 覆盖成 open-on-target）。未连接的远端先连接，密码/安装步骤仍由
 * ExecutionTargets 的全局对话框承担。
 */
export function EnvironmentSwitcher() {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const target = useExecutionTarget();
  const view = useConversationView();
  const { preview, marks } = usePreviewMode();
  const [open, setOpen] = useState(false);
  /** undefined = idle；null = 正在切到本地；string = 正在切到该目标。 */
  const [busyId, setBusyId] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState("");
  const [demo, setDemo] = useTargetMemory<{ kind: RemoteTargetKind; name: string } | null>("preview-execution-target", () => null);
  const wrapper = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const demoId = demo ? PREVIEW_SSH_TARGETS.find(item => item.name === demo.name)?.id ?? null : null;
  const currentId = preview ? demoId : target.id;
  /** 本地行永远是「此计算机」，不能取 target.name：切换远端后 target.name 是远端名。 */
  const localName = t("environment.local");
  const environmentOrder = useEnvironmentOrder();
  const rows: ReadonlyArray<EnvironmentRow> = preview
    ? [
        { id: null, kind: "local", name: localName },
        ...PREVIEW_SSH_TARGETS.map(item => ({ id: item.id, kind: "ssh" as const, name: item.name, status: { id: item.id, state: "connected" as const }, demo: true })),
      ]
    : applyStoredOrder([
        { id: null, kind: "local" as const, name: localName },
        ...target.inventory.profiles.map(profile => ({
          id: profile.id,
          kind: profile.kind ?? "ssh",
          name: profile.name,
          status: target.inventory.statuses.find(status => status.id === profile.id),
        })),
      ], environmentOrder, (row) => row.id ?? "local");
  const currentRow = rows.find(row => row.id === currentId);
  const currentStatus = preview ? undefined : target.inventory.statuses.find(status => status.id === target.id);
  const currentKind: RemoteTargetKind | "local" = preview ? (demo?.kind ?? "local") : target.kind;
  const currentName = currentRow?.name ?? target.name;
  const label = executionTargetLabel(currentKind, currentName);
  const busy = busyId !== undefined;

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      const node = event.target;
      if (node instanceof Node && wrapper.current?.contains(node)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => menu.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const choose = async (row: EnvironmentRow) => {
    setOpen(false);
    setError("");
    if (preview) {
      setDemo(row.id === null ? null : { kind: row.kind === "local" ? "ssh" : row.kind, name: row.name });
      return;
    }
    if (view?.store.focusTarget(row.id)) return;
    setBusyId(row.id);
    try {
      if (row.id !== null && row.status?.state !== "connected") await target.connect(row.id);
      await target.select(row.id);
    } catch (cause) {
      if (!alive.current) return;
      setError(cause instanceof Error && cause.message ? cause.message : t("shell.switchEnvironmentFailed"));
    } finally {
      if (alive.current) setBusyId(undefined);
    }
  };

  const hintFor = (row: EnvironmentRow): string | undefined => {
    if (busyId === row.id) return t("common.connecting");
    if (row.demo) return marks ? t("common.demo") : undefined;
    if (row.id === null) return row.id === currentId ? t("common.current") : undefined;
    return remoteStatusLabel(row.status, zh);
  };

  return <div className="sb-env" ref={wrapper}>
    <button
      ref={button}
      type="button"
      className="sb-env-btn"
      aria-haspopup="menu"
      aria-expanded={open}
      aria-busy={busy}
      aria-label={`${t("shell.switchEnvironment")} · ${label}`}
      onMouseDown={event => event.stopPropagation()}
      onClick={() => {
        setError("");
        setOpen(value => !value);
      }}
    >
      <Icon name={ICONS[currentKind]} extra="sm" />
      <span className="sb-env-name">{busy ? t("common.connecting") : label}</span>
      <span className={`dot ${busy ? "amber pulse" : toneOf(currentStatus)}`} aria-hidden="true" />
      <Icon name="chevron-ud" extra="sm chev" />
    </button>
    {open ? <div ref={menu} className="menu sb-env-menu" role="menu" aria-label={t("shell.environments")}>
      <div className="menu-label">{t("shell.environments")}</div>
      {rows.map(row => {
        const hint = hintFor(row);
        return <MenuItem
          key={row.id ?? "local"}
          leading={<span className="sb-env-row-icon"><Icon name={ICONS[row.kind]} extra="sm" /><span className={`dot ${row.id === null ? "green" : toneOf(row.status)}`} aria-hidden="true" /></span>}
          current={row.id === currentId}
          {...(hint === undefined ? {} : { hint })}
          disabled={busy}
          onClick={() => void choose(row)}
        >{executionTargetLabel(row.kind, row.name)}</MenuItem>;
      })}
      {error ? <div className="sb-env-error" role="alert">{error}</div> : null}
    </div> : null}
  </div>;
}
