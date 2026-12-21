import type { AccountQuotaWindow, AccountStatusResult } from "@omp-studio/studio-protocol";

export interface QuotaAccountRow {
  id: string;
  provider: string;
  label: string;
  plan: string | undefined;
  active: boolean;
  limits: AccountQuotaWindow[];
}

export function quotaFraction(limit: AccountQuotaWindow): number | undefined {
  if (limit.usedFraction !== undefined) return limit.usedFraction;
  const { used, limit: cap } = limit.amount ?? {};
  return used !== undefined && cap !== undefined && cap > 0 ? used / cap : undefined;
}

export function quotaAmountLabel(limit: AccountQuotaWindow, zh: boolean): string | undefined {
  const amount = limit.amount;
  if (!amount) return undefined;
  const format = (value: number) => Number.isInteger(value) ? String(value) : value.toFixed(2);
  if (amount.remaining !== undefined) return `${zh ? "剩余" : "left"} ${format(amount.remaining)} ${amount.unit}`;
  if (amount.used !== undefined && amount.limit !== undefined) return `${format(amount.used)} / ${format(amount.limit)} ${amount.unit}`;
  if (amount.used !== undefined) return `${format(amount.used)} ${amount.unit}`;
  return undefined;
}

export function quotaStatusLabel(status: AccountQuotaWindow["status"], zh: boolean): string {
  return ({
    ok: zh ? "可用" : "Available",
    warning: zh ? "接近上限" : "Near limit",
    exhausted: zh ? "已用尽" : "Exhausted",
    unknown: zh ? "未知" : "Unknown",
  })[status];
}

export function formatResetAt(resetsAt: number, zh: boolean): string {
  return new Intl.DateTimeFormat(zh ? "zh-CN" : undefined, {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date(resetsAt));
}

export function formatResetCountdown(resetsAt: number, zh: boolean): string {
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

export function quotaRowsFor(
  quota: AccountStatusResult | undefined,
  options: { provider?: string | undefined; showAll?: boolean; zh: boolean },
): QuotaAccountRow[] {
  if (!quota) return [];
  const rows: QuotaAccountRow[] = [
    ...quota.accounts.map(account => ({
      id: account.id,
      provider: account.provider,
      label: account.label,
      plan: account.subscriptionPlan,
      active: account.active,
      limits: account.limits,
    })),
    ...quota.unassigned.map((row, index) => ({
      id: `unassigned-${index}`,
      provider: row.provider,
      label: options.zh ? "未归属账户" : "Unattributed",
      plan: undefined,
      active: false,
      limits: row.limits,
    })),
  ];
  const provider = options.provider?.toLowerCase();
  const scoped = provider ? rows.filter(row => row.provider.toLowerCase() === provider) : rows;
  const active = scoped.filter(row => row.active);
  const chosen = options.showAll ? scoped : active.length ? active : scoped;
  const groups = new Map<string, QuotaAccountRow[]>();
  for (const row of chosen) {
    const key = row.provider.toLowerCase();
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const ordered = [...groups.values()].flatMap(group => options.showAll
    ? [...group.filter(row => row.active), ...group.filter(row => !row.active)]
    : group);
  return ordered.filter(row => row.limits.length > 0);
}
