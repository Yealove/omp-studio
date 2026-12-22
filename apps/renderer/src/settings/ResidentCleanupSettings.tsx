import { useCallback, useEffect, useMemo, useState } from "react";
import type { ResidentCleanupSettings, StudioClient } from "@omp-studio/client-contract";
import { AppSelect } from "../AppSelect";
import { useI18n } from "../i18n";
import { waitForCommandReceipt } from "../sessionLifecycle";
import { PREVIEW_CLEANUP_SETTINGS, previewResidentRows } from "../preview/residentCleanupPreview";
import { SettingRow, SettingSection, Switch } from "./SettingRow";

export interface ResidentCleanupSettingsProps {
  readonly client?: StudioClient | undefined;
  readonly visible: boolean;
  readonly preview: boolean;
  readonly onOpenManager?: () => void;
}

export function ResidentCleanupSettings({ client, visible, preview, onOpenManager }: ResidentCleanupSettingsProps) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [draft, setDraft] = useState<ResidentCleanupSettings>({ ...PREVIEW_CLEANUP_SETTINGS });
  const [saved, setSaved] = useState<ResidentCleanupSettings>({ ...PREVIEW_CLEANUP_SETTINGS });
  const [available, setAvailable] = useState(!preview && client !== undefined);
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [error, setError] = useState<string | undefined>();
  const [simulation, setSimulation] = useState<number | undefined>();

  useEffect(() => {
    if (!visible || preview || client === undefined) return;
    let active = true;
    void Promise.all([
      client.query("residents.cleanup.get", {}),
      client.query("residents.inspect", {}).catch(() => undefined),
    ]).then(([policy, snapshot]) => {
      if (!active) return;
      setSaved(policy);
      setDraft(policy);
      setAvailable(true);
      setSimulation(snapshot?.rows.filter(row => row.releaseable && row.idleMs !== undefined && row.idleMs >= policy.idleTimeoutMs).length);
    }).catch(() => { if (active) setAvailable(false); });
    return () => { active = false; };
  }, [client, preview, visible]);

  useEffect(() => {
    if (!visible || !preview) return;
    const rows = previewResidentRows(zh);
    setSimulation(rows.filter(row => row.releaseable && row.idleMs !== undefined && row.idleMs >= draft.idleTimeoutMs).length);
  }, [draft.idleTimeoutMs, preview, visible, zh]);

  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(saved), [draft, saved]);

  const save = useCallback(async () => {
    if (preview) {
      setSaved(draft);
      setStatus("saved");
      return;
    }
    if (client === undefined || status === "saving") return;
    setStatus("saving");
    setError(undefined);
    try {
      const handle = await client.command("residents.cleanup.set", draft);
      const receipt = await waitForCommandReceipt(client, handle.requestId);
      if (receipt.status === "failed") throw new Error(receipt.error.message);
      if (receipt.status !== "completed") return;
      setSaved(receipt.result as ResidentCleanupSettings);
      setStatus("saved");
    } catch (cause) {
      setStatus("failed");
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [client, draft, status]);

  const update = (patch: Partial<ResidentCleanupSettings>) => {
    setDraft(current => ({ ...current, ...patch }));
    setStatus("idle");
  };

  const timeoutValue = String(Math.round(draft.idleTimeoutMs / 60_000));
  const timeoutUnit = draft.idleTimeoutMs % (24 * 60 * 60_000) === 0 && draft.idleTimeoutMs >= 86_400_000
    ? "days" : draft.idleTimeoutMs >= 3_600_000 ? "hours" : "minutes";

  return (
    <SettingSection title={t("residents.settings.title")} desc={t("residents.settings.desc")}>
      <SettingRow label={t("residents.settings.enabled")} source={available ? "user" : "unavailable"} reason={t("residents.empty.unsupported")}>
        <Switch checked={draft.enabled} disabled={!available} onChange={enabled => update({ enabled })} label={t("residents.settings.enabled")} />
      </SettingRow>
      <SettingRow label={t("residents.settings.idleTimeout")} source={available ? "user" : "unavailable"}>
        <div className="res-settings-controls">
          <input className="res-manage-number" type="number" min={5} max={525600} disabled={!available} value={Number(timeoutValue)}
            aria-label={t("residents.settings.idleTimeout")}
            onChange={event => {
              const amount = Number(event.target.value);
              const unitMs = timeoutUnit === "days" ? 86_400_000 : timeoutUnit === "hours" ? 3_600_000 : 60_000;
              update({ idleTimeoutMs: Math.min(525_600, Math.max(5, amount)) * unitMs });
            }} />
          <AppSelect value={timeoutUnit} disabled={!available} onChange={event => {
            const amount = Number(timeoutValue) || 1;
            const unit = event.target.value as "minutes" | "hours" | "days";
            update({ idleTimeoutMs: amount * (unit === "days" ? 86_400_000 : unit === "hours" ? 3_600_000 : 60_000) });
          }} aria-label={t("residents.quick.custom")}>
            <option value="minutes">{t("residents.settings.unitMinute")}</option>
            <option value="hours">{t("residents.settings.unitHour")}</option>
            <option value="days">{t("residents.settings.unitDay")}</option>
          </AppSelect>
        </div>
      </SettingRow>
      <SettingRow label={t("residents.settings.maxResidents")} source={available ? "user" : "unavailable"}>
        <AppSelect value={draft.maxResidents === null ? "off" : String(draft.maxResidents)} disabled={!available} onChange={event => {
          const value = event.target.value;
          const maxResidents = value === "off" ? null : Number(value);
          update({ maxResidents, protectedRecent: maxResidents === null ? draft.protectedRecent : Math.min(draft.protectedRecent, maxResidents - 1) });
        }} aria-label={t("residents.settings.maxResidents")}>
          <option value="off">{t("residents.settings.maxResidentsOff")}</option>
          {[2, 4, 8, 12, 16, 24, 40, 100].map(value => <option key={value} value={value}>{value} {t("residents.settings.countUnit")}</option>)}
        </AppSelect>
      </SettingRow>
      <SettingRow label={t("residents.settings.memoryLimit")} source={available ? "user" : "unavailable"}>
        <AppSelect value={draft.memoryLimitBytes === null ? "off" : String(Math.round(draft.memoryLimitBytes / 1024 ** 3))} disabled={!available} onChange={event => {
          const value = event.target.value;
          update({ memoryLimitBytes: value === "off" ? null : Number(value) * 1024 ** 3 });
        }} aria-label={t("residents.settings.memoryLimit")}>
          <option value="off">{t("residents.settings.memoryLimitOff")}</option>
          {[2, 4, 6, 8, 12, 16, 32, 64].map(value => <option key={value} value={value}>{value} {t("residents.settings.gib")}</option>)}
        </AppSelect>
      </SettingRow>
      <SettingRow label={t("residents.settings.protectedRecent")} source={available ? "user" : "unavailable"} desc={t("residents.settings.safety")}>
        <AppSelect value={String(draft.protectedRecent)} disabled={!available} onChange={event => update({ protectedRecent: Number(event.target.value) })} aria-label={t("residents.settings.protectedRecent")}>
          {[0, 1, 2, 3, 5, 8, 12, 20].filter(value => draft.maxResidents === null || value < draft.maxResidents).map(value => <option key={value} value={value}>{value}</option>)}
        </AppSelect>
      </SettingRow>
      <SettingRow label={t("residents.settings.preview")} source={available ? "user" : "unavailable"}>
        <span>{simulation === undefined ? "—" : t("residents.settings.previewResult", { count: simulation })}</span>
      </SettingRow>
      <p className="settings-link-row">{t("residents.settings.autoNote")}</p>
      <div className="settings-link-row">
        {onOpenManager !== undefined ? <button type="button" className="btn small outline" onClick={onOpenManager}>{t("residents.settings.openManager")}</button> : null}
        <button type="button" className="btn small primary" disabled={!available || !dirty || status === "saving"} onClick={() => void save()}>{t("residents.settings.save")}</button>
        {status === "saved" ? <span role="status">{t("residents.settings.saved")}</span> : null}
        {status === "failed" ? <span role="alert">{t("residents.settings.saveFailed", { message: error ?? "" })}</span> : null}
      </div>
    </SettingSection>
  );
}
