import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ResidentCleanupSettings,
  ResidentProcessRow,
  ResidentReleaseResult,
  StudioClient,
} from "@omp-studio/client-contract";
import { AppSelect } from "../AppSelect";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { PREVIEW_CLEANUP_SETTINGS, previewResidentRows } from "../preview/residentCleanupPreview";
import { formatResidentDuration, formatResidentMemory } from "../residents/format";
import { waitForCommandReceipt } from "../sessionLifecycle";

type Filter = "all" | "releasable" | "protected";
type Sort = "idle" | "memory" | "recent";
type QuickUnit = "minutes" | "hours" | "days";

const REFRESH_MS = 10_000;
const PRESETS: ReadonlyArray<readonly [number, string]> = [
  [30, "residents.quick.m30"], [60, "residents.quick.h1"], [180, "residents.quick.h3"],
  [360, "residents.quick.h6"], [720, "residents.quick.h12"], [1440, "residents.quick.h24"],
  [4320, "residents.quick.d3"],
];

export function MobileResidentCleanupSheet({
  open,
  client,
  preview,
  marks,
  writable,
  currentSessionId,
  onClose,
  onOpenSettings,
}: {
  readonly open: boolean;
  readonly client: StudioClient | undefined;
  readonly preview: boolean;
  readonly marks: boolean;
  readonly writable: boolean;
  readonly currentSessionId: string | undefined;
  readonly onClose: () => void;
  readonly onOpenSettings: () => void;
}) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [rows, setRows] = useState<readonly ResidentProcessRow[]>([]);
  const [settings, setSettings] = useState<ResidentCleanupSettings>(PREVIEW_CLEANUP_SETTINGS);
  const [loadError, setLoadError] = useState<string | undefined>();
  const [unsupported, setUnsupported] = useState(false);
  const [filter, setFilter] = useState<Filter>("releasable");
  const [sort, setSort] = useState<Sort>("idle");
  const [search, setSearch] = useState("");
  const [quickUnit, setQuickUnit] = useState<QuickUnit>("minutes");
  const [quickValue, setQuickValue] = useState("60");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [results, setResults] = useState<readonly ResidentReleaseResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | undefined>();
  const [previewReleased, setPreviewReleased] = useState<ReadonlySet<string>>(new Set());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async () => {
    if (preview) {
      setRows(previewResidentRows(zh).filter(row => !previewReleased.has(row.sessionId)));
      setSettings(PREVIEW_CLEANUP_SETTINGS);
      setUnsupported(false);
      setLoadError(undefined);
      return;
    }
    if (client === undefined) return;
    try {
      const next = await client.query("residents.inspect", {});
      if (!mounted.current) return;
      setRows(next.rows);
      setUnsupported(false);
      setLoadError(next.memorySampled ? undefined : undefined);
    } catch (error) {
      if (!mounted.current) return;
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("CAPABILITY_UNAVAILABLE")) setUnsupported(true);
      else setLoadError(message);
    }
  }, [client, preview, previewReleased, zh]);

  const loadSettings = useCallback(async () => {
    if (preview || client === undefined) return;
    try {
      const next = await client.query("residents.cleanup.get", {});
      if (mounted.current) setSettings(next);
    } catch {
      // Older Hosts keep the default policy.
    }
  }, [client, preview]);

  useEffect(() => {
    if (!open) return;
    void load();
    void loadSettings();
    if (preview || client === undefined) return;
    let timer: number | undefined;
    const tick = () => {
      timer = window.setTimeout(() => {
        void load().finally(() => { if (open) tick(); });
      }, REFRESH_MS);
    };
    tick();
    return () => { if (timer !== undefined) window.clearTimeout(timer); };
  }, [client, load, loadSettings, open, preview]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || busy) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose, open]);

  const releasable = useCallback((row: ResidentProcessRow) =>
    row.releaseable && row.sessionId !== currentSessionId, [currentSessionId]);

  const releasableCount = rows.filter(releasable).length;
  const protectedCount = rows.length - releasableCount;
  const totalMemory = rows.reduce((sum, row) => sum + (row.memoryBytes ?? 0), 0);
  const selectedMemory = rows
    .filter(row => selected.has(row.instanceId))
    .reduce((sum, row) => sum + (row.memoryBytes ?? 0), 0);

  const filtered = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase();
    const matching = rows.filter(row => {
      if (filter === "releasable" && !releasable(row)) return false;
      if (filter === "protected" && releasable(row)) return false;
      return needle.length === 0 || (row.title ?? "").toLocaleLowerCase().includes(needle) ||
        row.workspaceName.toLocaleLowerCase().includes(needle);
    });
    return [...matching].sort((left, right) => {
      if (sort === "idle") return (right.idleMs ?? -1) - (left.idleMs ?? -1);
      if (sort === "memory") return (right.memoryBytes ?? 0) - (left.memoryBytes ?? 0);
      return right.lastUsedAt.localeCompare(left.lastUsedAt);
    });
  }, [filter, releasable, rows, search, sort]);

  const selectedRows = rows.filter(row => selected.has(row.instanceId) && releasable(row));

  const toggle = useCallback((instanceId: string) => {
    if (!writable) return;
    setSelected(previous => {
      const next = new Set(previous);
      if (next.has(instanceId)) next.delete(instanceId);
      else next.add(instanceId);
      return next;
    });
  }, [writable]);

  const applyMinutes = useCallback((minutes: number) => {
    if (!writable) return;
    setSelected(new Set(rows.filter(row =>
      releasable(row) && row.idleMs !== undefined && row.idleMs >= minutes * 60_000,
    ).map(row => row.instanceId)));
    setNotice(undefined);
  }, [releasable, rows, writable]);

  const applyCustom = useCallback(() => {
    const value = Number(quickValue);
    if (!Number.isFinite(value) || value <= 0) { setNotice(t("residents.quick.customHint")); return; }
    applyMinutes(Math.min(value * (quickUnit === "minutes" ? 1 : quickUnit === "hours" ? 60 : 1440), 525_600));
  }, [applyMinutes, quickUnit, quickValue, t]);

  const selectAll = useCallback(() => {
    if (!writable) return;
    setSelected(new Set(filtered.filter(releasable).map(row => row.instanceId)));
  }, [filtered, releasable, writable]);

  const executeStop = useCallback(async () => {
    if (!writable || busy) return;
    setBusy(true);
    setResults([]);
    const outcomes: ResidentReleaseResult[] = [];
    for (const target of selectedRows.slice(0, 3)) {
      if (preview) {
        setPreviewReleased(previous => new Set([...previous, target.sessionId]));
        outcomes.push({
          sessionId: target.sessionId,
          instanceId: target.instanceId,
          status: "released",
          finishedAt: new Date().toISOString(),
        });
      } else if (client !== undefined) {
        try {
          const handle = await client.command("residents.release", {
            sessionId: target.sessionId,
            instanceId: target.instanceId,
            activityRevision: target.activityRevision,
          });
          const receipt = await waitForCommandReceipt(client, handle.requestId);
          outcomes.push(receipt.status === "completed"
            ? receipt.result as ResidentReleaseResult
            : { sessionId: target.sessionId, instanceId: target.instanceId, status: "failed", reason: "stop_failed", finishedAt: new Date().toISOString() });
        } catch {
          outcomes.push({
            sessionId: target.sessionId,
            instanceId: target.instanceId,
            status: "failed",
            reason: "stop_failed",
            finishedAt: new Date().toISOString(),
          });
        }
      }
      setResults([...outcomes]);
    }
    if (mounted.current) {
      setBusy(false);
      setSelected(new Set());
    }
    void load();
  }, [busy, client, load, preview, selectedRows, writable]);

  if (!open) return null;

  const released = results.filter(result => result.status === "released").length;
  const skipped = results.filter(result => result.status === "skipped").length;
  const failed = results.filter(result => result.status === "failed").length;
  const idleTimeout = formatResidentDuration(Math.floor(settings.idleTimeoutMs / 60_000), t);
  const confirmTargets = selectedRows.slice(0, 3);

  return <>
    <button
      type="button"
      className="mobile-web-sheet-backdrop"
      aria-label={t("residents.close")}
      disabled={busy}
      onClick={onClose}
    />
    <section className="mobile-web-sheet is-residents-sheet" role="dialog" aria-modal="true" aria-label={t("residents.title")}>
      <div className="mobile-web-sheet-grip" aria-hidden="true" />
      <header className="mobile-web-sheet-head">
        <h2>{t("residents.title")}</h2>
        {preview && marks ? <span className="res-mobile-demo">{t("residents.demo")}</span> : null}
        <button type="button" className="mobile-web-icon-btn" aria-label={t("residents.close")} disabled={busy} onClick={onClose}>
          <Icon name="x" />
        </button>
      </header>
      <div className="mobile-web-sheet-body is-residents">
        <div className="res-mobile-meta">
          <span>{t("residents.mobile.scope")}</span>
          <button type="button" className="res-mobile-link" onClick={onOpenSettings}>{t("residents.mobile.openSettings")}</button>
        </div>
        <div className="res-mobile-auto">
          <span>{settings.enabled ? t("residents.mobile.autoOn") : t("residents.mobile.autoOff")}</span>
          {settings.enabled ? <small>{t("residents.mobile.autoDetail", { value: idleTimeout })}</small> : null}
        </div>
        {!writable ? <p className="res-mobile-notice" role="status">{t("residents.mobile.controlRequired")}</p> : null}

        <div className="res-mobile-stats">
          <div><span>{t("residents.stat.count")}</span><b>{rows.length}</b></div>
          <div><span>{t("residents.stat.releasable")}</span><b>{releasableCount}</b></div>
          <div><span>{t("residents.stat.memory")}</span><b>{formatResidentMemory(totalMemory, t("residents.table.unknown"))}</b></div>
        </div>

        <input
          className="res-mobile-search"
          type="search"
          value={search}
          placeholder={t("residents.filter.search")}
          aria-label={t("residents.filter.search")}
          onChange={event => setSearch(event.target.value)}
        />
        <div className="res-mobile-tabs" role="group" aria-label={t("residents.title")}>
          <button type="button" className={filter === "releasable" ? "is-active" : ""} onClick={() => setFilter("releasable")}>{t("residents.mobile.filterReleasable", { count: releasableCount })}</button>
          <button type="button" className={filter === "all" ? "is-active" : ""} onClick={() => setFilter("all")}>{t("residents.mobile.filterAll", { count: rows.length })}</button>
          <button type="button" className={filter === "protected" ? "is-active" : ""} onClick={() => setFilter("protected")}>{t("residents.mobile.filterProtected", { count: protectedCount })}</button>
        </div>
        <div className="res-mobile-controls">
          <AppSelect className="res-mobile-select" value={sort} aria-label={t("residents.filter.sortIdle")} onChange={event => setSort(event.target.value as Sort)}>
            <option value="idle">{t("residents.mobile.sortIdle")}</option>
            <option value="memory">{t("residents.mobile.sortMemory")}</option>
            <option value="recent">{t("residents.mobile.sortRecent")}</option>
          </AppSelect>
          <button type="button" className="res-mobile-action" disabled={!writable} onClick={selectAll}>{t("residents.selection.selectAll")}</button>
        </div>
        <div className="res-mobile-quick">
          <span>{t("residents.quick.label")}</span>
          <div className="res-mobile-chips">
            {PRESETS.map(([minutes, key]) => (
              <button key={key} type="button" disabled={!writable} onClick={() => applyMinutes(minutes)}>{t(key)}</button>
            ))}
          </div>
          <div className="res-mobile-custom">
            <input className="res-mobile-number" type="number" min="1" value={quickValue} aria-label={t("residents.quick.custom")} onChange={event => setQuickValue(event.target.value)} />
            <AppSelect className="res-mobile-select" value={quickUnit} aria-label={t("residents.quick.custom")} onChange={event => setQuickUnit(event.target.value as QuickUnit)}>
              <option value="minutes">{t("residents.quick.minutes")}</option>
              <option value="hours">{t("residents.quick.hours")}</option>
              <option value="days">{t("residents.quick.days")}</option>
            </AppSelect>
            <button type="button" disabled={!writable} onClick={applyCustom}>{t("residents.quick.apply")}</button>
          </div>
          {notice !== undefined ? <p className="res-mobile-note" role="status">{notice}</p> : null}
        </div>

        {unsupported ? <div className="res-mobile-empty" role="status">{t("residents.empty.unsupported")}</div> : null}
        {!unsupported && loadError !== undefined ? <div className="res-mobile-empty" role="alert">{t("residents.empty.loadFailed", { message: loadError })}</div> : null}
        {!unsupported && loadError === undefined && filtered.length === 0 ? (
          <div className="res-mobile-empty" role="status">{t(rows.length === 0 ? "residents.mobile.emptyNone" : "residents.mobile.emptyReleasable")}</div>
        ) : null}

        <div className="res-mobile-list">
          {filtered.map(row => {
            const canRelease = releasable(row);
            const isSelected = selected.has(row.instanceId);
            return <label key={row.instanceId} className={`res-mobile-card${canRelease ? "" : " is-protected"}`}>
              <input
                type="checkbox"
                checked={isSelected}
                disabled={!canRelease || !writable || busy}
                onChange={() => toggle(row.instanceId)}
              />
              <span className="res-mobile-card-main">
                <b>{row.title ?? t("residents.table.noTitle")}</b>
                <small>{row.workspaceName}</small>
                <span className="res-mobile-card-meta">
                  <span>{row.idleMs === undefined ? t("residents.table.unknown") : formatResidentDuration(Math.floor(row.idleMs / 60_000), t)}</span>
                  <span>{formatResidentMemory(row.memoryBytes, t("residents.table.unknown"))}</span>
                  <span>{t(`residents.status.${row.phase}`)}</span>
                </span>
                {canRelease ? null : (
                  <span className="res-mobile-reason">
                    {row.sessionId === currentSessionId
                      ? t("residents.table.current")
                      : row.blockReasons.map(reason => t(`residents.block.${reason}`)).join(" · ") || t("residents.table.protected")}
                  </span>
                )}
              </span>
            </label>;
          })}
        </div>

        {busy ? (
          <div className="res-mobile-progress" role="status">
            <span>{t("residents.progress.title")}</span>
            <b>{t("residents.progress.step", { done: results.length, total: Math.max(confirmTargets.length, 1) })}</b>
          </div>
        ) : null}
        {!busy && results.length > 0 ? (
          <div className="res-mobile-result" role="status">
            <b>{t("residents.result.title")}</b>
            <span>{t("residents.result.released", { count: released })}</span>
            <span>{t("residents.result.skipped", { count: skipped })}</span>
            <span>{t("residents.result.failed", { count: failed })}</span>
            {failed > 0 ? <button type="button" onClick={() => {
              setSelected(new Set(results.filter(result => result.status === "failed").map(result => result.instanceId)));
              setResults([]);
            }}>{t("residents.result.retry")}</button> : null}
          </div>
        ) : null}
      </div>
      <footer className="res-mobile-foot">
        <div>
          <b>{t("residents.mobile.selection", {
            count: selectedRows.length,
            value: formatResidentMemory(selectedMemory, t("residents.table.unknown")),
          })}</b>
          <small>{t("residents.mobile.scope")}</small>
        </div>
        <button type="button" disabled={selectedRows.length === 0 || !writable || busy} onClick={() => setSelected(new Set())}>{t("residents.selection.clear")}</button>
        <button type="button" className="is-danger" disabled={selectedRows.length === 0 || !writable || busy} onClick={() => setConfirming(true)}>{t("residents.mobile.stop")}</button>
      </footer>
    </section>
    {confirming ? (
      <div className="res-mobile-confirm-backdrop">
        <section className="mobile-web-sheet is-residents-confirm" role="alertdialog" aria-modal="true" aria-label={t("residents.confirm.title", { count: confirmTargets.length })}>
          <header className="mobile-web-sheet-head">
            <h2>{t("residents.confirm.title", { count: confirmTargets.length })}</h2>
          </header>
          <div className="mobile-web-sheet-body">
            <p>{t("residents.mobile.confirmNote")}</p>
            <ul>
              {confirmTargets.map(row => <li key={row.instanceId}>{row.title ?? t("residents.table.noTitle")}</li>)}
            </ul>
          </div>
          <footer className="res-mobile-foot">
            <button type="button" onClick={() => setConfirming(false)}>{t("residents.confirm.cancel")}</button>
            <button type="button" className="is-danger" onClick={() => { setConfirming(false); void executeStop(); }}>
              {t("residents.confirm.confirm", { count: confirmTargets.length })}
            </button>
          </footer>
        </section>
      </div>
    ) : null}
  </>;
}
