import { useCallback, useEffect, useRef, useState } from "react";
import type { ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import type { AccountStatusResult } from "@omp-studio/studio-protocol";
import { hostErrorMessage } from "../hostError";
import { getPreviewAccountStatus } from "../preview/accountsPreview";
import { readWorkbench } from "../workbenchRead";
import { quotaRowsFor, type QuotaAccountRow } from "./planQuota";

const QUOTA_TTL_MS = 5 * 60_000;

export interface AccountQuotaController {
  quota: AccountStatusResult | undefined;
  busy: boolean;
  error: string;
  canQuota: boolean;
  load: (refresh: boolean) => Promise<AccountStatusResult | undefined>;
  rows: (provider?: string | undefined, showAll?: boolean) => QuotaAccountRow[];
}

/**
 * Shared quota reader for the desktop token popup and the mobile usage sheets.
 * Uses `accounts.status.details` when the Runtime advertises it, falls back to
 * `accounts.status`, and only polls while the owning surface stays mounted.
 */
export function useAccountQuota({
  client,
  capabilities,
  preview,
  zh,
}: {
  client?: StudioClient | undefined;
  capabilities?: ClientBootstrap["capabilityManifest"] | undefined;
  preview: boolean;
  zh: boolean;
}): AccountQuotaController {
  const [quota, setQuota] = useState<AccountStatusResult>();
  const [quotaBusy, setQuotaBusy] = useState(false);
  const [quotaError, setQuotaError] = useState("");
  const quotaGeneration = useRef(0);
  const supports = useCallback(
    (id: string) => capabilities?.capabilities.some(row => row.id === id && row.grade !== "unavailable") === true,
    [capabilities],
  );
  const hasStatus = supports("accounts.status");
  const operation = supports("accounts.status.details") ? "accounts.status.details" : "accounts.status";
  const canQuota = preview || (client !== undefined && (hasStatus || supports("accounts.status.details")));
  const loadQuota = useCallback(async (refresh: boolean): Promise<AccountStatusResult | undefined> => {
    if (preview) {
      const previewStatus = getPreviewAccountStatus(zh);
      setQuota(previewStatus);
      return previewStatus;
    }
    if (!client || !canQuota) return undefined;
    const generation = ++quotaGeneration.current;
    setQuotaBusy(true);
    setQuotaError("");
    try {
      const result = await readWorkbench(client, operation, { refresh }, capabilities, 45_000);
      if (generation === quotaGeneration.current) {
        setQuota(result);
        return result;
      }
    } catch (cause) {
      if (generation === quotaGeneration.current) setQuotaError(hostErrorMessage(cause, zh ? "额度读取失败" : "Quota lookup failed"));
    } finally {
      if (generation === quotaGeneration.current) setQuotaBusy(false);
    }
    return undefined;
  }, [canQuota, capabilities, client, operation, preview, zh]);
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
      // Serve the Runtime's last report first: opening the surface must not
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
  }, [canQuota, loadQuota, preview, zh]);
  const rows = useCallback(
    (provider?: string | undefined, showAll = false) => quotaRowsFor(quota, { provider, showAll, zh }),
    [quota, zh],
  );
  // Keep relative reset labels moving while the quota surface stays open.
  const [, setClock] = useState(0);
  const hasRows = rows().length > 0 || rows(undefined, true).length > 0;
  useEffect(() => {
    if (!canQuota || !hasRows) return;
    const timer = window.setInterval(() => setClock(value => value + 1), 30_000);
    return () => window.clearInterval(timer);
  }, [canQuota, hasRows]);
  return { quota, busy: quotaBusy, error: quotaError, canQuota, load: loadQuota, rows };
}
