import { useEffect } from "react";
import type { ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import type { SessionTelemetrySnapshot } from "@omp-studio/studio-protocol";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import type { ViewedSessionTelemetryState } from "../telemetry/useViewedSessionTelemetry";
import { PlanQuotaSection } from "../usage/PlanQuotaSection";
import { TokenUsagePanel } from "../usage/TokenUsagePanel";
import { useAccountQuota } from "../usage/useAccountQuota";

export type MobileUsageSheetKind = "tokens" | "plan";

export function MobileUsageSheet({
  kind,
  telemetry,
  previewTelemetry,
  view,
  client,
  capabilities,
  currentProvider,
  onClose,
  onOpenCounter,
  onManageAccounts,
}: {
  kind: MobileUsageSheetKind;
  telemetry: SessionTelemetrySnapshot | null;
  previewTelemetry?: SessionTelemetrySnapshot | undefined;
  view: ViewedSessionTelemetryState | undefined;
  client?: StudioClient | undefined;
  capabilities?: ClientBootstrap["capabilityManifest"] | undefined;
  currentProvider?: string | undefined;
  onClose: () => void;
  onOpenCounter: () => void;
  onManageAccounts: () => void;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview, marks } = usePreviewMode();
  const title = kind === "tokens" ? (zh ? "Token 用量" : "Token usage") : (zh ? "套餐用量" : "Plan usage");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return <>
    <button
      type="button"
      className="mobile-web-sheet-backdrop"
      aria-label={zh ? "关闭用量面板" : "Close usage sheet"}
      onClick={onClose}
    />
    <section className="mobile-web-sheet is-usage-sheet" role="dialog" aria-modal="true" aria-label={title}>
      <div className="mobile-web-sheet-grip" aria-hidden="true" />
      <header className="mobile-web-sheet-head">
        <h2>{title}</h2>
        {kind === "plan" && preview && marks ? <span className="usage-status">{zh ? "演示" : "Demo"}</span> : null}
        <button type="button" className="mobile-web-icon-btn" aria-label={zh ? "关闭" : "Close"} onClick={onClose}>
          <Icon name="x" />
        </button>
      </header>
      {kind === "tokens" ? (
        <div className="mobile-web-sheet-body is-usage">
          <TokenUsagePanel
            embedded
            telemetry={telemetry}
            previewTelemetry={previewTelemetry}
            view={view}
            client={client}
            capabilities={capabilities}
            currentProvider={currentProvider}
            onOpenCounter={onOpenCounter}
            onClose={onClose}
          />
        </div>
      ) : (
        <MobilePlanUsage client={client} capabilities={capabilities} onManageAccounts={onManageAccounts} />
      )}
    </section>
  </>;
}

function MobilePlanUsage({
  client,
  capabilities,
  onManageAccounts,
}: {
  client?: StudioClient | undefined;
  capabilities?: ClientBootstrap["capabilityManifest"] | undefined;
  onManageAccounts: () => void;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview } = usePreviewMode();
  const { quota, busy, error, canQuota, rows, load } = useAccountQuota({ client, capabilities, preview, zh });
  const accountRows = rows(undefined, true);
  return <div className="mobile-web-sheet-body is-usage-plan">
    {canQuota ? (
      <PlanQuotaSection
        rows={accountRows}
        busy={busy}
        error={error}
        refreshedAt={quota?.refreshedAt}
        loaded={quota !== undefined}
        zh={zh}
        onRefresh={() => { void load(true); }}
        className="mobile-usage-quotas"
      />
    ) : (
      <div className="usage-empty" role="status">
        <Icon name="package" />
        <strong>{zh ? "此 Runtime 不支持套餐用量" : "This Runtime does not report plan usage"}</strong>
        <p>{zh ? "请在桌面端账户页查看，或更新 Runtime 后重试。" : "Check the desktop accounts page, or update the Runtime and try again."}</p>
      </div>
    )}
    <div className="mobile-usage-actions">
      <button type="button" className="mobile-usage-action" onClick={onManageAccounts}>
        <Icon name="settings" extra="sm" />
        <span>{zh ? "账户、额度与重置券" : "Accounts, quotas and saved resets"}</span>
        <Icon name="chevron-r" extra="sm" />
      </button>
    </div>
  </div>;
}
