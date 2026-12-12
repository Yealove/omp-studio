import type { AccountQuotaWindow } from "@omp-studio/studio-protocol";

const HAS_CJK = /[\u3400-\u9fff]/u;

/**
 * Runtime quota windows carry provider-supplied labels such as `5-hour limit`
 * and `Weekly limit`. Chinese UI needs stable names for the common windows while
 * leaving provider-specific labels readable.
 */
export function quotaWindowLabel(limit: AccountQuotaWindow, zh: boolean): string {
  const label = limit.label.trim();
  if (!zh || HAS_CJK.test(label)) return label;
  const id = limit.id.toLowerCase();
  const normalized = label.toLowerCase().replaceAll(/[\s_-]+/gu, " ");
  if (id === "kiro:credits" || normalized.includes("monthly plan")) return "月度计划额度";
  if (id.startsWith("kiro:bonus") || normalized.includes("bonus")) return "赠送额度";
  if (id.startsWith("kiro:add-on") || normalized.includes("purchased")) return "已购额度";
  if (id === "kiro:overage" || normalized.includes("overage")) return "超额用量";
  if (id === "5h" || normalized === "5h" || normalized.includes("5 hour") || normalized.includes("5-hour")) return "5 小时额度";
  if (id === "7d" || normalized.includes("week") || normalized.includes("7 day") || normalized.includes("7-day")) return "每周额度";
  if (normalized.includes("credit") && (normalized.includes("balance") || normalized.includes("remaining"))) return "额度余额";
  if (normalized.includes("credit")) return "额度余额";
  if (normalized.includes("month")) return "每月额度";
  if (normalized.includes("day")) return "每日额度";
  return label;
}

/** Provider reset hints are English ("resets"); the localized UI supplies its own. */
export function quotaResetLabel(limit: AccountQuotaWindow, zh: boolean, fallback: string): string {
  const label = limit.resetLabel?.trim();
  if (zh) return label && HAS_CJK.test(label) ? label : fallback;
  return label ?? fallback;
}

/**
 * Balance-only windows (Credit balance, Key budget) have no used fraction, so
 * the provider reports status "unknown". Showing "未知" under a concrete
 * remaining amount is misleading; answer with the balance state instead.
 */
export function quotaBalanceStatus(limit: AccountQuotaWindow, zh: boolean): string | undefined {
  if (limit.status !== "unknown" || limit.amount?.remaining === undefined) return undefined;
  return limit.amount.remaining > 0 ? (zh ? "可用" : "Available") : (zh ? "已用尽" : "Exhausted");
}
