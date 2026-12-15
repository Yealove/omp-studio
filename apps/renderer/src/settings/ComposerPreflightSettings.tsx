import { useEffect, useRef, useState } from "react";
import type { ComposerPreflightModel, ComposerPreflightSettings as Settings, StudioClient } from "@omp-studio/client-contract";
import { AppSelect } from "../AppSelect";
import { useI18n } from "../i18n";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { usePreviewMode } from "../preview/PreviewContext";
import { previewPreflightSettings } from "../preview/preflightPreview";
import "../composer/preflight.css";

/** Settings → Interaction → send-time preflight toggle and dedicated model. */
export function ComposerPreflightSettings({
  client,
  visible = true,
}: {
  client?: StudioClient | undefined;
  visible?: boolean;
}) {
  const { preview, marks } = usePreviewMode();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [settings, setSettings] = useState<Settings | undefined>(() =>
    preview ? previewPreflightSettings(zh) : undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);

  useEffect(() => {
    generation.current++;
    setError("");
    if (preview) {
      setSettings(previewPreflightSettings(zh));
      return () => { generation.current++; };
    }
    if (!visible || !client) {
      setSettings(undefined);
      return () => { generation.current++; };
    }
    const epoch = generation.current;
    const read = () => {
      void client.query("composer.preflight.get", {}).then(result => {
        if (generation.current === epoch) setSettings(result);
      }).catch(cause => {
        if (generation.current === epoch) setError(hostErrorMessage(cause, zh ? "无法读取发送前检查设置" : "Could not read preflight settings"));
      });
    };
    read();
    window.addEventListener("omp-preflight-changed", read);
    return () => {
      generation.current++;
      window.removeEventListener("omp-preflight-changed", read);
    };
  }, [client, preview, visible, zh]);

  const save = async (patch: { readonly enabled?: boolean; readonly model?: ComposerPreflightModel | null }) => {
    if (!settings || busy) return;
    const next: { enabled: boolean; model?: ComposerPreflightModel | null } = {
      enabled: patch.enabled ?? settings.enabled,
      ...("model" in patch ? { model: patch.model } : {}),
    };
    if (preview) {
      const model = next.model === null ? undefined : (next.model ?? settings.model);
      setSettings(old => {
        if (!old) return old;
        const { model: _previous, ...rest } = old;
        return { ...rest, enabled: next.enabled, ...(model === undefined ? {} : { model }) };
      });
      return;
    }
    if (!client) return;
    setBusy(true);
    setError("");
    try {
      const handle = await client.command("composer.preflight.set", {
        enabled: next.enabled,
        ...(next.model === undefined ? {} : { model: next.model }),
      });
      const result = await waitReceipt<Settings>(client, handle.requestId);
      if (result) setSettings(result);
      window.dispatchEvent(new Event("omp-preflight-changed"));
    } catch (cause) {
      setError(hostErrorMessage(cause, zh ? "保存发送前检查设置失败" : "Could not save preflight settings"));
    } finally {
      setBusy(false);
    }
  };

  const selector = settings?.model ? `${settings.model.provider}/${settings.model.id}` : "";
  const selectedOption = settings?.models.find(option => option.selector === selector);
  const unavailable = settings !== undefined && !settings.runtimeSupported;

  return <details className="runtime-credentials" open={false}>
    <summary>{zh ? "发送前检查" : "Pre-send check"}{preview && marks ? (zh ? " · 演示" : " · Demo") : ""}</summary>
    {!settings
      ? error ? <p role="alert">{error}</p> : <p className="small muted">{zh ? "正在读取设置…" : "Loading settings…"}</p>
      : <>
        <p className="small muted">{zh
          ? "发送前用单独选择的模型检查本轮消息是否缺少目标；需要补充时先让你确认，不会自动改写或发送。"
          : "Before sending, a separately selected model checks whether the message names its target; if context is missing you confirm before anything changes or is sent."}</p>
        <label className="preflight-setting-row">
          <input
            type="checkbox"
            checked={settings.enabled}
            disabled={busy}
            onChange={event => void save({ enabled: event.target.checked })}
          />
          <span>{zh ? "开启发送前检查" : "Enable pre-send check"}</span>
        </label>
        <label className="preflight-setting-row">
          <span>{zh ? "预检模型" : "Preflight model"}</span>
          <AppSelect
            aria-label={zh ? "预检模型" : "Preflight model"}
            value={selector}
            disabled={busy || settings.models.length === 0}
            onChange={event => {
              const option = settings.models.find(item => item.selector === event.target.value);
              void save({ model: option ? { provider: option.provider, id: option.id } : null });
            }}
          >
            <option value="">{zh ? "选择模型" : "Select a model"}</option>
            {settings.models.map(option => <option key={option.selector} value={option.selector} disabled={!option.available}>
              {option.providerName} / {option.name}{option.available ? "" : ` (${option.reason ?? (zh ? "不可用" : "Unavailable")})`}
            </option>)}
          </AppSelect>
        </label>
        {selectedOption && !selectedOption.available
          ? <p role="status">{selectedOption.reason ?? (zh ? "所选模型当前不可用。" : "The selected model is unavailable.")}</p>
          : null}
        {unavailable
          ? <p role="status">{zh ? "当前 Runtime 不支持发送前检查，请升级 Runtime。" : "This Runtime does not support pre-send checks. Upgrade the Runtime."}</p>
          : null}
        {settings.unavailableReason ? <p role="status">{settings.unavailableReason}</p> : null}
        {settings.enabled && !settings.model && !unavailable
          ? <p role="status">{zh ? "请选择一个预检模型。" : "Select a preflight model."}</p>
          : null}
        {error ? <p role="alert">{error}</p> : null}
      </>}
  </details>;
}
