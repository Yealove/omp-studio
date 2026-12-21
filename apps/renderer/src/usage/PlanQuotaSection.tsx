import { Icon } from "../icons";
import { quotaWindowLabel } from "../models/quotaLabels";
import type { QuotaAccountRow } from "./planQuota";
import { formatResetAt, formatResetCountdown, quotaAmountLabel, quotaFraction, quotaStatusLabel } from "./planQuota";

export function PlanQuotaSection({
  rows,
  busy,
  error,
  refreshedAt,
  loaded,
  provider,
  zh,
  onRefresh,
  title,
  className,
}: {
  rows: readonly QuotaAccountRow[];
  busy: boolean;
  error: string;
  refreshedAt: number | undefined;
  loaded: boolean;
  provider?: string | undefined;
  zh: boolean;
  onRefresh: () => void;
  title?: string | undefined;
  className?: string | undefined;
}) {
  const label = title ?? (zh ? "套餐额度" : "Plan quotas");
  return <section className={`usage-quotas${className ? ` ${className}` : ""}`} aria-label={label}>
    <div className="usage-quota-head">
      <span className="usage-section-label">{label}</span>
      {busy ? <span className="usage-quota-time" role="status">{zh ? "刷新中…" : "Refreshing…"}</span> : refreshedAt ? <span className="usage-quota-time">{new Date(refreshedAt).toLocaleTimeString()}</span> : null}
      <button type="button" className="icon-btn" aria-label={zh ? "刷新额度" : "Refresh quotas"} aria-busy={busy} data-tip={zh ? (busy ? "正在刷新额度" : "刷新额度") : (busy ? "Refreshing quotas" : "Refresh quotas")} disabled={busy} onClick={onRefresh}><Icon name="refresh" extra={busy ? "sm usage-quota-spin" : "sm"} /></button>
    </div>
    {error ? <p className="usage-quota-note" role="alert">{error}</p> : null}
    {!error && (busy || !loaded) && !rows.length ? <p className="usage-quota-note" role="status">{zh ? "正在读取额度…" : "Loading quotas…"}</p> : null}
    {rows.map(account => <div className="usage-quota-account" key={account.id}>
      <div className="usage-quota-account-head">
        <b className="usage-quota-provider">{account.provider}</b>
        <span className="usage-quota-account-label">{account.label}</span>
        {account.plan ? <span className="usage-quota-plan">{account.plan}</span> : null}
        {account.active ? <span className="chip blue xs">{zh ? "当前" : "Active"}</span> : null}
      </div>
      <ul>
        {account.limits.map(limit => {
          const fraction = quotaFraction(limit);
          const amount = quotaAmountLabel(limit, zh);
          const windowLabel = quotaWindowLabel(limit, zh);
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
              <span>{windowLabel}{stateText ? <span className="usage-quota-state">{zh ? `（${stateText}）` : ` (${stateText})`}</span> : null}</span>
              <span className="usage-quota-value">
                {fraction !== undefined && amount ? <small>{amount}</small> : null}
                <b>{fraction !== undefined ? `${(fraction * 100).toFixed(1)}%` : amount ?? quotaStatusLabel(limit.status, zh)}</b>
              </span>
            </div>
            {fraction !== undefined ? <span className={`usage-quota-meter${tone ? ` is-${tone}` : ""}`} role="meter" aria-label={windowLabel} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(1, fraction) * 100)}><i style={{ width: `${Math.min(1, fraction) * 100}%` }} /></span> : null}
            {meta ? <small>{meta}</small> : null}
          </li>;
        })}
      </ul>
    </div>)}
    {!busy && !error && loaded && !rows.length ? <p className="usage-quota-note">{provider ? (zh ? "当前对话的供应商未提供套餐额度" : "No plan quota is reported for this conversation's provider.") : (zh ? "未读取到套餐额度" : "No plan quota reported")}</p> : null}
  </section>;
}
