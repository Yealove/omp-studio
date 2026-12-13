import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import type { ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import type { AccountQuotaWindow, AccountStatusResult, GenerationSpeedTelemetry, ReportedCredits, SessionCopilotCredits, SessionTelemetrySnapshot } from "@omp-studio/studio-protocol";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { usePreviewMode } from "../preview/PreviewContext";
import { getPreviewAccountStatus } from "../preview/accountsPreview";
import { previewTokenUsage } from "../preview/tokenUsagePreview";
import type { ViewedSessionTelemetryState } from "../telemetry/useViewedSessionTelemetry";
import { fmtTokens } from "./tokenUsage";
import { quotaWindowLabel } from "../models/quotaLabels";
import { GenerationSpeed } from "./GenerationSpeed";
import "./tokenUsagePanel.css";

type UsageRow = { label: string; value: string };
const QUOTA_TTL_MS = 5 * 60_000;
export interface TokenUsageData {
  total: string;
  turn: string;
  cost: string;
  cacheHit: string;
  parts: { kind: "input" | "output" | "cache"; value: string; weight: number }[];
  rows: UsageRow[];
  offTranscript?: readonly {kind: string; requests: number; tokens: number}[] | undefined;
  decisionModels?: readonly {purpose: string; provider: string; model: string; requests: number; tokens: number}[] | undefined;
  details: UsageRow[];
  copilotCredits?: SessionCopilotCredits | undefined;
  generationSpeed?: GenerationSpeedTelemetry | undefined;
}

function formatCost(value: number): string {
  return Number.isFinite(value) && value > 0 ? `≈$${value.toFixed(4)}` : "—";
}

function quotaFraction(limit: AccountQuotaWindow): number | undefined {
  if (limit.usedFraction !== undefined) return limit.usedFraction;
  const { used, limit: cap } = limit.amount ?? {};
  return used !== undefined && cap !== undefined && cap > 0 ? used / cap : undefined;
}

function quotaAmountLabel(limit: AccountQuotaWindow, zh: boolean): string | undefined {
  const amount = limit.amount;
  if (!amount) return undefined;
  const format = (value: number) => Number.isInteger(value) ? String(value) : value.toFixed(2);
  if (amount.remaining !== undefined) return `${zh ? "剩余" : "left"} ${format(amount.remaining)} ${amount.unit}`;
  if (amount.used !== undefined && amount.limit !== undefined) return `${format(amount.used)} / ${format(amount.limit)} ${amount.unit}`;
  if (amount.used !== undefined) return `${format(amount.used)} ${amount.unit}`;
  return undefined;
}

function quotaStatusLabel(status: AccountQuotaWindow["status"], zh: boolean): string {
  return ({
    ok: zh ? "可用" : "Available",
    warning: zh ? "接近上限" : "Near limit",
    exhausted: zh ? "已用尽" : "Exhausted",
    unknown: zh ? "未知" : "Unknown",
  })[status];
}

function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function formatResetAt(resetsAt: number, zh: boolean): string {
  return new Intl.DateTimeFormat(zh ? "zh-CN" : undefined, {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date(resetsAt));
}

function formatResetCountdown(resetsAt: number, zh: boolean): string {
  const remaining = resetsAt - Date.now();
  if (remaining <= 0) return zh ? "即将重置" : "resetting now";
  const totalMinutes = Math.max(1, Math.ceil(remaining / 60_000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const parts = [
    days > 0 ? (zh ? `${days} 天` : `${days}d`) : "",
    hours > 0 ? (zh ? `${hours} 小时` : `${hours}h`) : "",
    // Day-scale windows (weekly quotas) round to hours; minutes are noise there.
    days === 0 && minutes > 0 ? (zh ? `${minutes} 分` : `${minutes}m`) : "",
  ].filter(Boolean);
  return zh ? `${parts.join(" ")}后` : `in ${parts.join(" ")}`;
}

function liveTokenUsage(telemetry: SessionTelemetrySnapshot, zh: boolean): TokenUsageData {
  const { tokens, lastCompletedTurn: turn } = telemetry;
  const cache = tokens.cacheRead + tokens.cacheWrite;
  const generationSpeed = telemetry.generationSpeed;
  const latest = generationSpeed?.latestTurn;
  const completedAt = latest ? latest.completedAt ?? Date.parse(telemetry.capturedAt) : turn ? Date.parse(turn.completedAt) : NaN;
  const turnDuration = latest ? completedAt - latest.startedAt : turn?.durationMs;
  const sessionStart = generationSpeed?.turns[0]?.startedAt;
  // The summary rows keep the per-turn first-token and decode readings even
  // when the full generation-speed curve is unavailable.
  const tps = telemetry.generationTps ?? turn?.tps;
  const ttft = turn?.ttftMs;
  const decodeTps = turn?.decodeTps;
  const details: UsageRow[] = [
    { label: zh ? "推理 Token" : "Reasoning tokens", value: fmtTokens(tokens.reasoning) },
    { label: zh ? "缓存读取" : "Cache read", value: fmtTokens(tokens.cacheRead) },
    { label: zh ? "缓存写入" : "Cache write", value: fmtTokens(tokens.cacheWrite) },
  ];
  if (!generationSpeed && telemetry.generationTps !== undefined) details.push({ label: zh ? "原生平滑速率" : "Native smoothed rate", value: `${telemetry.generationTps.toFixed(1)} tok/s` });
  if (telemetry.advisorCost !== undefined) details.push({ label: zh ? "Advisor 费用" : "Advisor cost", value: formatCost(telemetry.advisorCost) });
  if (telemetry.treeCost !== undefined) details.push({ label: zh ? "会话树费用 (USD)" : "Session tree (USD)", value: `$${telemetry.treeCost.toFixed(4)}` });
  if (telemetry.budget) details.push({
    label: zh ? "费用预算" : "Budget",
    value: `${telemetry.budget.maxCost === null ? "—" : `$${telemetry.budget.maxCost}`} · ${telemetry.budget.limitReached ? (zh ? "已达上限" : "Cap reached") : (zh ? "未达上限" : "Below cap")}`,
  });
  for (const [kind, count] of Object.entries(telemetry.editRejections ?? {})) {
    details.push({ label: `${zh ? "编辑拒绝" : "Edit rejection"} · ${kind}`, value: String(count) });
  }
  if (telemetry.servedModel) details.push({ label: zh ? "实际服务模型" : "Served model", value: telemetry.servedModel });
  if (telemetry.requestedModel && telemetry.requestedModel !== telemetry.servedModel) {
    details.push({ label: zh ? "请求模型" : "Requested model", value: telemetry.requestedModel });
  }
  return {
    total: fmtTokens(tokens.total),
    generationSpeed,
    copilotCredits: telemetry.copilotCredits,
    offTranscript: telemetry.offTranscript, decisionModels: telemetry.decisionModels,
    turn: latest?.totalTokens !== undefined ? fmtTokens(latest.totalTokens) : turn ? fmtTokens(turn.total) : "—",
    cost: formatCost(tokens.cost),
    cacheHit: `${tokens.cacheRead + tokens.input > 0 ? Math.round(tokens.cacheRead / (tokens.cacheRead + tokens.input) * 100) : 0}%`,
    parts: [
      { kind: "input", value: fmtTokens(tokens.input), weight: tokens.input },
      { kind: "output", value: fmtTokens(tokens.output), weight: tokens.output },
      { kind: "cache", value: fmtTokens(cache), weight: cache },
    ],
    rows: [
      { label: zh ? "本轮输入 / 输出" : "Turn input / output", value: latest?.inputTokens !== undefined ? `${fmtTokens(latest.inputTokens)} / ${fmtTokens(latest.outputTokens)}` : turn ? `${fmtTokens(turn.input)} / ${fmtTokens(turn.output)}` : "—" },
      { label: zh ? "本轮耗时" : "Turn duration", value: turnDuration !== undefined ? formatDuration(turnDuration) : "—" },
      sessionStart !== undefined && Number.isFinite(completedAt) && !generationSpeed?.historyTruncated
        ? { label: zh ? "会话总耗时" : "Session duration", value: formatDuration(completedAt - sessionStart) }
        : { label: zh ? "上轮完成于" : "Last completed", value: Number.isFinite(completedAt) ? new Date(completedAt).toLocaleTimeString(zh ? "zh-CN" : "en-GB") : "—" },
      { label: zh ? "首 Token 等待" : "Time to first token", value: ttft !== undefined ? formatDuration(ttft) : "—" },
      { label: zh ? "生成速度" : "Generation speed", value: tps !== undefined ? `${tps.toFixed(1)} tok/s` : "—" },
      { label: zh ? "纯生成速度" : "Decode speed", value: decodeTps !== undefined ? `${decodeTps.toFixed(1)} tok/s` : "—" },
    ],
    details,
  };
}

function UsageRows({ rows }: { rows: UsageRow[] }) {
  return <dl className="usage-rows">{rows.map(row => <div className="usage-row" key={row.label}>
    <dt>{row.label}</dt><dd>{row.value}</dd>
  </div>)}</dl>;
}

function CopilotCredits({ credits, zh }: { credits: SessionCopilotCredits; zh: boolean }) {
  const number = new Intl.NumberFormat(zh ? "zh" : "en", { maximumFractionDigits: 9 });
  const format = (charge: ReportedCredits) => `${number.format(charge.reported)}${charge.unreportedCalls ? "+" : ""}`;
  const rows = [
    ...(credits.subagents ? [{ label: zh ? "其中子代理" : "Of which subagents", value: format(credits.subagents) }] : []),
    ...(credits.retries ? [{ label: zh ? "其中重试前已计费的尝试" : "Of which discarded retry attempts", value: format(credits.retries) }] : []),
    ...(credits.unreportedCalls ? [{ label: zh ? "服务端未报告费用的调用" : "Calls without a reported charge", value: number.format(credits.unreportedCalls) }] : []),
  ];
  const title = zh ? "Copilot AI 积分" : "Copilot AI Credits";
  return <section className="usage-round" aria-label={title}>
    <UsageRows rows={[{ label: title, value: format(credits) }, ...rows]} />
  </section>;
}

export function TokenUsagePanel({ telemetry, previewTelemetry, view, client, capabilities, currentProvider, onOpenCounter, onClose }: {
  telemetry: SessionTelemetrySnapshot | null;
  previewTelemetry?: SessionTelemetrySnapshot | undefined;
  view: ViewedSessionTelemetryState | undefined;
  client?: StudioClient | undefined;
  capabilities?: ClientBootstrap["capabilityManifest"] | undefined;
  /** Provider used by the conversation whose usage is shown; quotas stay scoped to it. */
  currentProvider?: string | undefined;
  onOpenCounter: () => void;
  onClose: () => void;
}) {
  const { preview, marks } = usePreviewMode();
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [quota, setQuota] = useState<AccountStatusResult>();
  const [quotaBusy, setQuotaBusy] = useState(false);
  const [quotaError, setQuotaError] = useState("");
  const quotaGeneration = useRef(0);
  const canQuota = preview || (client !== undefined && capabilities?.capabilities.some(row => row.id === "accounts.status" && row.grade !== "unavailable") === true);
  const loadQuota = useCallback(async (refresh: boolean): Promise<AccountStatusResult | undefined> => {
    if (preview) { setQuota(getPreviewAccountStatus(zh)); return getPreviewAccountStatus(zh); }
    if (!client || !canQuota) return undefined;
    const generation = ++quotaGeneration.current;
    setQuotaBusy(true);
    setQuotaError("");
    try {
      const handle = await client.command("accounts.status", { refresh });
      const result = await waitReceipt<{ result: AccountStatusResult }>(client, handle.requestId, 45_000);
      if (generation === quotaGeneration.current) {
        setQuota(result.result);
        return result.result;
      }
    } catch (cause) {
      if (generation === quotaGeneration.current) setQuotaError(hostErrorMessage(cause, zh ? "额度读取失败" : "Quota lookup failed"));
    } finally {
      if (generation === quotaGeneration.current) setQuotaBusy(false);
    }
    return undefined;
  }, [canQuota, client, preview, zh]);
  useEffect(() => {
    quotaGeneration.current += 1;
    if (!canQuota) return;
    if (preview) { setQuota(getPreviewAccountStatus(zh)); return; }
    let alive = true;
    let timer: number | undefined;
    const arm = (refreshedAt: number | undefined) => {
      if (timer !== undefined) window.clearTimeout(timer);
      const age = refreshedAt === undefined ? QUOTA_TTL_MS : Date.now() - refreshedAt;
      const delay = refreshedAt !== undefined && age >= 0 && age < QUOTA_TTL_MS ? QUOTA_TTL_MS - age : QUOTA_TTL_MS;
      timer = window.setTimeout(() => { void tick(); }, Math.max(1_000, delay));
    };
    const tick = async () => {
      if (!alive) return;
      const result = await loadQuota(true);
      if (!alive) return;
      arm(result?.refreshedAt);
    };
    const start = async () => {
      // Serve the Runtime's last report first: opening the popup must not
      // force a network probe when the five-minute window is still fresh.
      const cached = await loadQuota(false);
      if (!alive) return;
      if (cached?.refreshedAt !== undefined && Date.now() - cached.refreshedAt < QUOTA_TTL_MS) {
        arm(cached.refreshedAt);
        return;
      }
      const result = await loadQuota(true);
      if (!alive) return;
      arm(result?.refreshedAt);
    };
    void start();
    return () => {
      alive = false;
      if (timer !== undefined) window.clearTimeout(timer);
      quotaGeneration.current += 1;
    };
  }, [canQuota, loadQuota, preview]);
  const quotaRows = (() => {
    if (!quota) return [];
    const rows = [
      ...quota.accounts.map(account => ({ id: account.id, provider: account.provider, label: account.label, plan: account.subscriptionPlan, active: account.active, limits: account.limits })),
      ...quota.unassigned.map((row, index) => ({ id: `unassigned-${index}`, provider: row.provider, label: zh ? "未归属账户" : "Unattributed", plan: undefined, active: false, limits: row.limits })),
    ];
    const provider = currentProvider?.toLowerCase();
    const scoped = provider ? rows.filter(row => row.provider.toLowerCase() === provider) : rows;
    const active = scoped.filter(row => row.active);
    return (active.length ? active : scoped).filter(row => row.limits.length > 0);
  })();
  // Keep relative reset labels moving while the popup stays open.
  const [, setClock] = useState(0);
  useEffect(() => {
    if (!canQuota || quotaRows.length === 0) return;
    const timer = window.setInterval(() => setClock(value => value + 1), 30_000);
    return () => window.clearInterval(timer);
  }, [canQuota, quotaRows.length]);
  const source = preview ? previewTelemetry : telemetry;
  const data = source ? liveTokenUsage(source, zh) : preview ? previewTokenUsage(zh) : null;
  const status = preview ? (marks ? (zh ? "演示" : "Demo") : null)
    : !telemetry ? t(view?.status === "loading" ? "common.loading" : "common.unavailable")
    : t(view?.source === "persisted" ? "shell.lastRecorded" : view?.source === "archive-recomputed" ? "shell.currentEnvRecomputed" : "shell.realtime");
  const labels = { input: t("shell.inputTokens"), output: t("shell.outputTokens"), cache: t("shell.cacheTokens") };
  return <section className="usage-panel">
    <header className="usage-header">
      <Icon name="zap" extra="sm" /><h2>{t("shell.tokenUsage")}</h2>
      {status ? <span className="usage-status">{status}</span> : null}
      <button type="button" className="icon-btn usage-close" aria-label={zh ? "关闭用量详情" : "Close usage details"} onClick={onClose}><Icon name="x" extra="sm" /></button>
    </header>
    <div className="usage-scroll">
      {data ? <>
        <div className="usage-totals">
          <div><span className="usage-label">{t("shell.totalTokens")}</span><strong>{data.total}</strong><span className="usage-sub">{zh ? "本轮" : "This turn"} <b>{data.turn}</b></span></div>
          <div><span className="usage-label">{t("shell.cost")}</span><strong>{data.cost}</strong><span className="usage-sub">{zh ? "缓存命中" : "Cache hit"} <b className="usage-cache-hit">{data.cacheHit}</b></span></div>
        </div>
        {data.copilotCredits && <CopilotCredits credits={data.copilotCredits} zh={zh} />}
        <section className="usage-composition" aria-label={t("shell.composition")}>
          <div className="usage-section-label">{zh ? "用量构成" : "Token breakdown"}</div>
          <div className="usage-bar" aria-hidden="true">{data.parts.filter(part => part.weight > 0).map(part => <i key={part.kind} className={`usage-${part.kind}`} style={{ flexGrow: part.weight }} />)}</div>
          <dl className="usage-legend">{data.parts.map(part => <div key={part.kind}>
            <dt><i className={`usage-${part.kind}`} />{labels[part.kind]}</dt><dd>{part.value}</dd>
          </div>)}</dl>
        </section>
        <div className="usage-round"><UsageRows rows={data.rows} /></div>
        <GenerationSpeed key={preview ? "preview" : telemetry?.sessionId} data={data.generationSpeed} />
        {([
          { key: "off", icon: "layers", title: zh ? "旁路辅助调用" : "Off-transcript calls", note: zh ? "不进入对话的后台调用" : "Background calls outside the chat", rows: data.offTranscript?.map(row => ({
            id: row.kind, label: ({ title: zh ? "会话标题" : "Session title", jobCaption: zh ? "作业摘要" : "Job caption", judge: zh ? "评判" : "Judge", cacheWarming: zh ? "缓存预热" : "Cache warming" } as Record<string, string>)[row.kind] ?? row.kind, detail: undefined, requests: row.requests, tokens: row.tokens })) },
          { key: "judge", icon: "brain", title: zh ? "评判模型" : "Decision models", note: zh ? "原生 Judge 按用途计" : "Native judges by purpose", rows: data.decisionModels?.map(row => ({
            id: `${row.provider}/${row.model}/${row.purpose}`, label: row.purpose, detail: `${row.provider}/${row.model}`, requests: row.requests, tokens: row.tokens })) },
        ] as const).map(group => {
          if (!group.rows?.length) return null;
          const tokens = group.rows.reduce((sum, row) => sum + row.tokens, 0);
          const requests = group.rows.reduce((sum, row) => sum + row.requests, 0);
          return <details key={group.key} className="usage-disclosure">
            <summary data-marker="none"><Icon name={group.icon} extra="sm" /><span>{group.title}</span><span className="usage-summary-meta">{fmtTokens(tokens)} · {requests} {zh ? "次" : requests === 1 ? "call" : "calls"}</span><Icon name="chevron-r" extra="sm usage-chevron" /></summary>
            <div className="usage-disclosure-body">
              <p className="usage-share-note">{group.note}</p>
              <ul className="usage-share">{group.rows.map(row => <li key={row.id}>
                <span className="usage-share-label">{row.label}{row.detail ? <code>{row.detail}</code> : null}</span>
                <span className="usage-share-value">{fmtTokens(row.tokens)}<small>{row.requests} {zh ? "次" : row.requests === 1 ? "call" : "calls"}</small></span>
                <i className="usage-share-bar" aria-hidden style={{ "--share": `${tokens > 0 ? Math.max(2, row.tokens / tokens * 100) : 0}%` } as CSSProperties} />
              </li>)}</ul>
            </div>
          </details>;
        })}
        <details className="usage-disclosure">
          <summary data-marker="none"><Icon name="chart" extra="sm" /><span>{zh ? "更多用量明细" : "More usage details"}</span><Icon name="chevron-r" extra="sm usage-chevron" /></summary>
          <div className="usage-disclosure-body"><UsageRows rows={data.details} /></div>
        </details>
        {canQuota ? <section className="usage-quotas" aria-label={zh ? "套餐额度" : "Plan quotas"}>
          <div className="usage-quota-head">
            <span className="usage-section-label">{zh ? "套餐额度" : "Plan quotas"}</span>
            {quotaBusy ? <span className="usage-quota-time" role="status">{zh ? "刷新中…" : "Refreshing…"}</span> : quota?.refreshedAt ? <span className="usage-quota-time">{new Date(quota.refreshedAt).toLocaleTimeString()}</span> : null}
            <button type="button" className="icon-btn" aria-label={zh ? "刷新额度" : "Refresh quotas"} aria-busy={quotaBusy} data-tip={zh ? (quotaBusy ? "正在刷新额度" : "刷新额度") : (quotaBusy ? "Refreshing quotas" : "Refresh quotas")} disabled={quotaBusy} onClick={() => void loadQuota(true)}><Icon name="refresh" extra={quotaBusy ? "sm usage-quota-spin" : "sm"} /></button>
          </div>
          {quotaError ? <p className="usage-quota-note" role="alert">{quotaError}</p> : null}
          {quotaBusy && !quotaRows.length ? <p className="usage-quota-note" role="status">{zh ? "正在读取额度…" : "Loading quotas…"}</p> : null}
          {quotaRows.map(account => <div className="usage-quota-account" key={account.id}>
            <div className="usage-quota-account-head">
              <b>{account.provider}</b>
              <span>{account.label}</span>
              {account.plan ? <span className="usage-quota-plan">{account.plan}</span> : null}
              {account.active ? <span className="chip blue xs">{zh ? "当前" : "Active"}</span> : null}
            </div>
            <ul>
              {account.limits.map(limit => {
                const fraction = quotaFraction(limit);
                const amount = quotaAmountLabel(limit, zh);
                const label = quotaWindowLabel(limit, zh);
                // Balance-only windows already say "remaining 32.41 credits" on
                // the value line; a second "available" line adds nothing.
                const balanceOnly = limit.status === "unknown" && limit.amount?.remaining !== undefined;
                const stateText = balanceOnly ? undefined : quotaStatusLabel(limit.status, zh);
                const meta = [
                  limit.resetsAt ? `${zh ? "重置" : "resets"} ${formatResetCountdown(limit.resetsAt, zh)}${zh ? "（" : " ("}${formatResetAt(limit.resetsAt, zh)}${zh ? "）" : ")"}` : undefined,
                ].filter(Boolean).join(" · ");
                const tone = limit.status === "exhausted" || (fraction ?? 0) >= 0.95 ? "danger" : limit.status === "warning" || (fraction ?? 0) >= 0.8 ? "warn" : "";
                return <li key={`${account.id}:${limit.id}`} className="usage-quota-item">
                  <div className="usage-quota-line">
                    <span>{label}{stateText ? <span className="usage-quota-state">{zh ? `（${stateText}）` : ` (${stateText})`}</span> : null}</span>
                    <span className="usage-quota-value">
                      {fraction !== undefined && amount ? <small>{amount}</small> : null}
                      <b>{fraction !== undefined ? `${(fraction * 100).toFixed(1)}%` : amount ?? quotaStatusLabel(limit.status, zh)}</b>
                    </span>
                  </div>
                  {fraction !== undefined ? <span className={`usage-quota-meter${tone ? ` is-${tone}` : ""}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(1, fraction) * 100)}><i style={{ width: `${Math.min(1, fraction) * 100}%` }} /></span> : null}
                  {meta ? <small>{meta}</small> : null}
                </li>;
              })}
            </ul>
          </div>)}
          {!quotaBusy && !quotaError && quota !== undefined && !quotaRows.length ? <p className="usage-quota-note">{currentProvider ? (zh ? "当前对话的供应商未提供套餐额度" : "No plan quota is reported for this conversation's provider.") : (zh ? "未读取到套餐额度" : "No plan quota reported")}</p> : null}
        </section> : null}
      </> : <div className="usage-empty" role="status"><Icon name="chart" /><strong>{view?.status === "loading" ? (zh ? "正在读取用量…" : "Loading usage…") : (zh ? "暂无用量记录" : "No usage recorded")}</strong><p>{zh ? "会话用量可用后，将在这里显示。" : "Session usage will appear here when available."}</p></div>}
    </div>
    <footer className="telemetry-footer"><button type="button" onClick={onOpenCounter}><Icon name="code" extra="sm" /><span>{zh ? "离线 Token 计数" : "Offline token counter"}</span><Icon name="external" extra="sm" /></button></footer>
  </section>;
}
