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
import { waitForCommandReceipt } from "../sessionLifecycle";
import { PREVIEW_CLEANUP_SETTINGS, previewResidentRows } from "../preview/residentCleanupPreview";
import { formatResidentDuration, formatResidentMemory } from "./format";
import "../styles/residents.css";

export interface ResidentCleanupDialogProps {
  readonly open: boolean;
  readonly client: StudioClient | undefined;
  readonly preview: boolean;
  readonly marks: boolean;
  readonly initialSessionId?: string;
  readonly onClose: () => void;
  readonly onOpenSettings?: () => void;
}

type StatusFilter = "all" | "releasable" | "working" | "protected";
type SortKey = "memory" | "idle" | "started" | "project" | "title";
type QuickUnit = "minutes" | "hours" | "days";

const REFRESH_MS = 5_000;

export function ResidentCleanupDialog({ open, client, preview, marks, initialSessionId, onClose, onOpenSettings }: ResidentCleanupDialogProps) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [rows, setRows] = useState<readonly ResidentProcessRow[]>([]);
  const [settings, setSettings] = useState<ResidentCleanupSettings>(PREVIEW_CLEANUP_SETTINGS);
  const [loadError, setLoadError] = useState<string | undefined>();
  const [unsupported, setUnsupported] = useState(false);
  const [sampledAt, setSampledAt] = useState<string | undefined>();
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [project, setProject] = useState("all");
  const [sort, setSort] = useState<SortKey>("memory");
  const [search, setSearch] = useState("");
  const [quickUnit, setQuickUnit] = useState<QuickUnit>("minutes");
  const [quickValue, setQuickValue] = useState("60");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [confirmTargets, setConfirmTargets] = useState<readonly ResidentProcessRow[] | undefined>();
  const [results, setResults] = useState<readonly ResidentReleaseResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | undefined>();
  const [previewReleased, setPreviewReleased] = useState<ReadonlySet<string>>(new Set());
  const mounted = useRef(true);
  const headRef = useRef<HTMLHeadingElement | null>(null);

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
      setSampledAt(new Date().toISOString());
      return;
    }
    if (client === undefined) return;
    try {
      const next = await client.query("residents.inspect", {});
      if (!mounted.current) return;
      setRows(next.rows);
      setSampledAt(next.generatedAt);
      setUnsupported(false);
      setLoadError(undefined);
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
      // Old Hosts simply leave the default policy in place.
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
    if (!open || initialSessionId === undefined) return;
    const row = rows.find(candidate => candidate.sessionId === initialSessionId && candidate.releaseable);
    if (row !== undefined) setSelected(new Set([row.instanceId]));
  }, [initialSessionId, open, rows]);

  useEffect(() => {
    if (!open) return;
    headRef.current?.focus();
  }, [open]);

  const projects = useMemo(() => [...new Set(rows.map(row => row.workspaceName))].sort((a, b) => a.localeCompare(b)), [rows]);
  const filtered = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase();
    const matches = rows.filter(row => {
      if (project !== "all" && row.workspaceName !== project) return false;
      if (statusFilter === "releasable" && !row.releaseable) return false;
      if (statusFilter === "protected" && row.releaseable) return false;
      if (statusFilter === "working" && row.phase === "idle") return false;
      return needle.length === 0 || `${row.title ?? ""} ${row.workspaceName}`.toLocaleLowerCase().includes(needle);
    });
    return matches.sort((left, right) => {
      if (sort === "memory") return (right.memoryBytes ?? -1) - (left.memoryBytes ?? -1);
      if (sort === "idle") return (right.idleMs ?? -1) - (left.idleMs ?? -1);
      if (sort === "started") return Date.parse(left.startedAt) - Date.parse(right.startedAt);
      if (sort === "project") return left.workspaceName.localeCompare(right.workspaceName);
      return (left.title ?? "").localeCompare(right.title ?? "");
    });
  }, [project, rows, search, sort, statusFilter]);

  const selectedRows = useMemo(() => filtered.filter(row => selected.has(row.instanceId) && row.releaseable), [filtered, selected]);
  const releasableCount = rows.filter(row => row.releaseable).length;
  const protectedCount = rows.length - releasableCount;
  const workingCount = rows.filter(row => row.phase !== "idle").length;
  const totalMemory = rows.reduce((sum, row) => sum + (row.memoryBytes ?? 0), 0);
  const releasableMemory = selectedRows.reduce((sum, row) => sum + (row.memoryBytes ?? 0), 0);
  const unknownSelected = selectedRows.filter(row => row.memoryBytes === undefined).length;

  const toggle = useCallback((instanceId: string) => {
    setSelected(previous => {
      const next = new Set(previous);
      if (next.has(instanceId)) next.delete(instanceId);
      else next.add(instanceId);
      return next;
    });
  }, []);

  const selectReleasable = useCallback((onlyIdle: boolean) => {
    setSelected(new Set(filtered
      .filter(row => row.releaseable && (!onlyIdle || row.phase === "idle"))
      .map(row => row.instanceId)));
  }, [filtered]);

  const quickMinutes = useMemo(() => {
    const value = Number(quickValue);
    if (!Number.isFinite(value) || value <= 0) return undefined;
    return Math.min(value * (quickUnit === "minutes" ? 1 : quickUnit === "hours" ? 60 : 1440), 525_600);
  }, [quickUnit, quickValue]);

  const applyQuick = useCallback(() => {
    if (quickMinutes === undefined) { setNotice(t("residents.quick.customHint")); return; }
    setSelected(new Set(rows
      .filter(row => row.releaseable && row.idleMs !== undefined && row.idleMs >= quickMinutes * 60_000)
      .map(row => row.instanceId)));
    setNotice(undefined);
  }, [quickMinutes, rows, t]);

  const requestStop = useCallback(() => {
    if (selectedRows.length === 0 || busy) return;
    setConfirmTargets(selectedRows);
    setResults([]);
  }, [busy, selectedRows]);

  const executeStop = useCallback(async () => {
    const targets = confirmTargets;
    if (targets === undefined || busy) return;
    setConfirmTargets(undefined);
    setBusy(true);
    setResults([]);
    const outcomes: ResidentReleaseResult[] = [];
    for (const target of targets) {
      if (preview) {
        setPreviewReleased(previous => new Set([...previous, target.sessionId]));
        outcomes.push({ sessionId: target.sessionId, instanceId: target.instanceId, status: "released", finishedAt: new Date().toISOString() });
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
          outcomes.push({ sessionId: target.sessionId, instanceId: target.instanceId, status: "failed", reason: "stop_failed", finishedAt: new Date().toISOString() });
        }
      }
      setResults([...outcomes]);
    }
    if (mounted.current) setBusy(false);
    void load();
  }, [busy, client, confirmTargets, load, preview]);

  if (!open) return null;

  const released = results.filter(result => result.status === "released").length;
  const skipped = results.filter(result => result.status === "skipped").length;
  const failed = results.filter(result => result.status === "failed").length;

  return (
    <div className="modal-backdrop res-manage-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <section className="modal res-manage" role="dialog" aria-modal="true" aria-labelledby="res-manage-title">
        <header className="modal-head">
          <h2 id="res-manage-title" ref={headRef} tabIndex={-1}>
            <Icon name="pulse" extra="sm" /> {t("residents.title")}
          </h2>
          <button type="button" className="icon-btn" aria-label={t("residents.close")} disabled={busy} onClick={onClose}><Icon name="x" extra="sm" /></button>
        </header>
        <div className="modal-body res-manage-body">
          <p className="res-manage-subtitle">{t("residents.subtitle")}</p>
          <div className="res-manage-meta">
            <span>{t("residents.scope")}</span>
            {preview && marks ? <span className="res-manage-demo">{t("residents.demo")}</span> : null}
            <button type="button" className="btn outline small" disabled={busy} onClick={() => void load()}><Icon name="refresh" extra="sm" />{t("residents.refresh")}</button>
          </div>

          <div className="res-manage-stats">
            <div><span>{t("residents.stat.count")}</span><b>{rows.length}</b></div>
            <div><span>{t("residents.stat.memory")}</span><b>{formatResidentMemory(totalMemory, t("residents.table.unknown"))}</b></div>
            <div><span>{t("residents.stat.releasable")}</span><b>{releasableCount}</b></div>
            <div><span>{t("residents.stat.releasableMemory")}</span><b>{formatResidentMemory(releasableMemory, t("residents.table.unknown"))}</b></div>
          </div>
          {sampledAt !== undefined ? <p className="res-manage-note">{t("residents.stat.sampledAt", { time: new Date(sampledAt).toLocaleTimeString(zh ? "zh-CN" : "en-US") })}</p> : null}
          {selectedRows.some(row => row.memoryBytes === undefined) ? <p className="res-manage-note">{t("residents.stat.unknownMemory")}</p> : null}
          {loadError !== undefined ? <p className="res-manage-error" role="alert">{t("residents.empty.loadFailed", { message: loadError })}</p> : null}

          {unsupported ? <p className="res-manage-empty" role="status">{t("residents.empty.unsupported")}</p> : (
            <>
              <div className="res-manage-toolbar">
                <input className="res-manage-search" value={search} onChange={event => setSearch(event.target.value)} placeholder={t("residents.filter.search")} aria-label={t("residents.filter.search")} />
                <AppSelect value={project} onChange={event => { setProject(event.target.value); setSelected(new Set()); }} aria-label={t("residents.filter.projectAll")}>
                  <option value="all">{t("residents.filter.projectAll")}</option>
                  {projects.map(name => <option key={name} value={name}>{name}</option>)}
                </AppSelect>
                <AppSelect value={sort} onChange={event => setSort(event.target.value as SortKey)} aria-label={t("residents.filter.sortMemory")}>
                  <option value="memory">{t("residents.filter.sortMemory")}</option>
                  <option value="idle">{t("residents.filter.sortIdle")}</option>
                  <option value="started">{t("residents.filter.sortStarted")}</option>
                  <option value="project">{t("residents.filter.sortProject")}</option>
                  <option value="title">{t("residents.filter.sortTitle")}</option>
                </AppSelect>
              </div>

              <div className="res-manage-filters" role="group" aria-label={t("residents.quick.label")}>
                <button type="button" className={statusFilter === "all" ? "chip active" : "chip"} onClick={() => setStatusFilter("all")}>{t("residents.filter.all", { count: rows.length })}</button>
                <button type="button" className={statusFilter === "releasable" ? "chip active" : "chip"} onClick={() => setStatusFilter("releasable")}>{t("residents.filter.releasable", { count: releasableCount })}</button>
                <button type="button" className={statusFilter === "working" ? "chip active" : "chip"} onClick={() => setStatusFilter("working")}>{t("residents.filter.working", { count: workingCount })}</button>
                <button type="button" className={statusFilter === "protected" ? "chip active" : "chip"} onClick={() => setStatusFilter("protected")}>{t("residents.filter.protected", { count: protectedCount })}</button>
              </div>

              <div className="res-manage-quick">
                <span>{t("residents.quick.label")}</span>
                {([["m30", 30, "minutes"], ["h1", 1, "hours"], ["h3", 3, "hours"], ["h6", 6, "hours"], ["h12", 12, "hours"], ["h24", 24, "hours"], ["d3", 3, "days"]] as const).map(([key, value, unit]) => (
                  <button key={key} type="button" className="chip" onClick={() => { setQuickUnit(unit); setQuickValue(String(value)); setSelected(new Set(rows.filter(row => row.releaseable && row.idleMs !== undefined && row.idleMs >= value * (unit === "minutes" ? 60_000 : unit === "hours" ? 3_600_000 : 86_400_000)).map(row => row.instanceId))); }}>
                    {t(`residents.quick.${key}`)}
                  </button>
                ))}
                <input className="res-manage-number" type="number" min={1} max={quickUnit === "minutes" ? 525600 : quickUnit === "hours" ? 8760 : 365} value={quickValue} aria-label={t("residents.quick.customHint")} onChange={event => setQuickValue(event.target.value)} />
                <AppSelect value={quickUnit} onChange={event => setQuickUnit(event.target.value as QuickUnit)} aria-label={t("residents.quick.custom")}>
                  <option value="minutes">{t("residents.quick.minutes")}</option>
                  <option value="hours">{t("residents.quick.hours")}</option>
                  <option value="days">{t("residents.quick.days")}</option>
                </AppSelect>
                <button type="button" className="btn outline small" onClick={applyQuick}>{t("residents.quick.apply")}</button>
              </div>
              {notice !== undefined ? <p className="res-manage-note" role="status">{notice}</p> : null}

              <div className="res-manage-table-wrap">
                <table className="res-manage-table">
                  <thead><tr>
                    <th scope="col"><input type="checkbox" aria-label={t("residents.selection.selectAll")} checked={filtered.length > 0 && filtered.every(row => !row.releaseable || selected.has(row.instanceId))} disabled={filtered.every(row => !row.releaseable)} onChange={() => setSelected(selectedRows.length === filtered.filter(row => row.releaseable).length ? new Set() : new Set(filtered.filter(row => row.releaseable).map(row => row.instanceId)))} /></th>
                    <th scope="col">{t("residents.table.session")}</th>
                    <th scope="col">{t("residents.table.status")}</th>
                    <th scope="col">{t("residents.table.memory")}</th>
                    <th scope="col">{t("residents.table.idle")}</th>
                  </tr></thead>
                  <tbody>
                    {filtered.length === 0 ? <tr><td colSpan={5} className="res-manage-empty-cell">{t(rows.length === 0 ? "residents.empty.none" : "residents.empty.noMatch")}</td></tr> : filtered.map(row => {
                      const reason = row.blockReasons[0];
                      return <tr key={row.instanceId} className={row.releaseable ? undefined : "is-protected"}>
                        <td><input type="checkbox" aria-label={row.title ?? t("residents.table.noTitle")} checked={selected.has(row.instanceId)} disabled={!row.releaseable || busy} onChange={() => toggle(row.instanceId)} /></td>
                        <td><b>{row.title ?? t("residents.table.noTitle")}</b><small>{row.workspaceName}</small></td>
                        <td>
                          <span className={`res-manage-status s-${row.phase}`}>{t(`residents.status.${row.phase}`)}</span>
                          {row.blockReasons.map(item => <small key={item} data-tip={t(`residents.block.${item}`)}>{t(`residents.block.${item}`)}</small>)}
                        </td>
                        <td>{formatResidentMemory(row.memoryBytes, t("residents.table.unknown"))}</td>
                        <td>{row.idleMs === undefined ? t("residents.table.unknown") : formatResidentDuration(Math.floor(row.idleMs / 60_000), t)}</td>
                      </tr>;
                    })}
                  </tbody>
                </table>
              </div>
              {rows.length > 0 && releasableCount === 0 ? <p className="res-manage-empty" role="status">{t("residents.empty.allProtected")}</p> : null}
            </>
          )}

          {busy ? <div className="res-manage-progress" role="status"><span>{t("residents.progress.title")}</span><b>{t("residents.progress.step", { done: results.length, total: (confirmTargets ?? []).length || selectedRows.length })}</b></div> : null}
          {results.length > 0 && !busy ? (
            <div className="res-manage-result" role="status">
              <b>{t("residents.result.title")}</b>
              <span>{t("residents.result.released", { count: released })}</span>
              <span>{t("residents.result.skipped", { count: skipped })}</span>
              <span>{t("residents.result.failed", { count: failed })}</span>
              {failed > 0 ? <button type="button" className="btn outline small" onClick={() => { setSelected(new Set(results.filter(result => result.status === "failed").map(result => result.instanceId))); setResults([]); }}>{t("residents.result.retry")}</button> : null}
            </div>
          ) : null}
        </div>
        <footer className="modal-foot res-manage-foot">
          <div>
            <span>{t("residents.selection.selected", { count: selectedRows.length })}</span>
            {unknownSelected > 0 ? <small>{t("residents.selection.selectedUnknown", { count: unknownSelected })}</small> : null}
            {releasableMemory > 0 ? <small>{t("residents.selection.estimate", { value: formatResidentMemory(releasableMemory, t("residents.table.unknown")) })}</small> : null}
          </div>
          <div className="res-manage-actions">
            {onOpenSettings !== undefined ? <button type="button" className="btn outline" onClick={onOpenSettings}><Icon name="settings" extra="sm" />{t("residents.settings.title")}</button> : null}
            <button type="button" className="btn outline" disabled={selectedRows.length === 0 || busy} onClick={() => setSelected(new Set())}>{t("residents.selection.clear")}</button>
            <button type="button" className="btn outline" disabled={releasableCount === 0 || busy} onClick={() => selectReleasable(false)}>{t("residents.selection.selectAll")}</button>
            <button type="button" className="btn danger" disabled={selectedRows.length === 0 || busy} onClick={requestStop}>{t("residents.selection.stop", { count: selectedRows.length })}</button>
            <button type="button" className="btn outline" onClick={onClose}>{t("residents.close")}</button>
          </div>
        </footer>
      </section>

      {confirmTargets !== undefined ? (
        <div className="modal-backdrop res-confirm-backdrop">
          <section className="modal res-confirm" role="alertdialog" aria-modal="true" aria-labelledby="res-confirm-title">
            <header className="modal-head"><h2 id="res-confirm-title">{t("residents.confirm.title", { count: confirmTargets.length })}</h2></header>
            <div className="modal-body">
              <p>{t("residents.confirm.body")}</p>
              <details><summary>{t("residents.confirm.list")}</summary><ul>{confirmTargets.map(row => <li key={row.instanceId}>{row.title ?? t("residents.table.noTitle")} · {row.workspaceName}</li>)}</ul></details>
            </div>
            <footer className="modal-foot">
              <button type="button" className="btn outline" onClick={() => setConfirmTargets(undefined)}>{t("residents.confirm.cancel")}</button>
              <button type="button" className="btn danger" onClick={() => void executeStop()}>{t("residents.confirm.confirm", { count: confirmTargets.length })}</button>
            </footer>
          </section>
        </div>
      ) : null}
    </div>
  );
}
