import { useEffect, useRef, useState } from "react";
import type { ComposerPolishModel, ComposerPolishSettings as Settings, StudioClient } from "@omp-studio/client-contract";
import { AppSelect } from "../AppSelect";
import { useI18n } from "../i18n";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { usePreviewMode } from "../preview/PreviewContext";
import { previewPolishSettings } from "../preview/polishPreview";
import "../composer/polish.css";

/** Settings → Interaction → manual AI draft polish toggle, model and prompt. */
export function ComposerPolishSettings({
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
    preview ? previewPolishSettings(zh) : undefined);
  const [promptDraft, setPromptDraft] = useState(() =>
    preview ? previewPolishSettings(zh).systemPrompt : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  useEffect(() => {
    if (settings) setPromptDraft(settings.systemPrompt);
  }, [settings?.systemPrompt]);

  useEffect(() => {
    generation.current++;
    setError("");
    if (preview) {
      setSettings(previewPolishSettings(zh));
      return () => { generation.current++; };
    }
    if (!visible || !client) {
      setSettings(undefined);
      return () => { generation.current++; };
    }
    const epoch = generation.current;
    const read = () => {
      void client.query("composer.polish.get", {}).then(result => {
        if (generation.current === epoch) setSettings(result);
      }).catch(cause => {
        if (generation.current === epoch) setError(hostErrorMessage(cause, zh ? "无法读取 AI 润色设置" : "Could not read AI polish settings"));
      });
    };
    read();
    window.addEventListener("omp-polish-changed", read);
    return () => {
      generation.current++;
      window.removeEventListener("omp-polish-changed", read);
    };
  }, [client, preview, visible, zh]);

  const save = async (patch: {
    readonly enabled?: boolean;
    readonly model?: ComposerPolishModel | null;
    readonly systemPrompt?: string | null;
  }) => {
    if (!settings || busy) return;
    const next: { enabled: boolean; model?: ComposerPolishModel | null } = {
      enabled: patch.enabled ?? settings.enabled,
      ...("model" in patch ? { model: patch.model } : {}),
    };
    if (preview) {
      const model = next.model === null ? undefined : (next.model ?? settings.model);
      const systemPrompt = patch.systemPrompt === null
        ? settings.defaultSystemPrompt
        : patch.systemPrompt ?? settings.systemPrompt;
      if (patch.systemPrompt !== undefined) setPromptDraft(systemPrompt);
      setSettings(old => {
        if (!old) return old;
        const { model: _previous, ...rest } = old;
        return {
          ...rest,
          enabled: next.enabled,
          ...(model === undefined ? {} : { model }),
          systemPrompt,
          systemPromptOverridden: systemPrompt !== old.defaultSystemPrompt,
        };
      });
      return;
    }
    if (!client) return;
    setBusy(true);
    setError("");
    try {
      const handle = await client.command("composer.polish.set", {
        enabled: next.enabled,
        ...(next.model === undefined ? {} : { model: next.model }),
        ...(patch.systemPrompt === undefined ? {} : { systemPrompt: patch.systemPrompt }),
      });
      const result = await waitReceipt<Settings>(client, handle.requestId);
      if (result) setSettings(result);
      window.dispatchEvent(new Event("omp-polish-changed"));
    } catch (cause) {
      setError(hostErrorMessage(cause, zh ? "保存 AI 润色设置失败" : "Could not save AI polish settings"));
    } finally {
      setBusy(false);
    }
  };

  const selector = settings?.model ? `${settings.model.provider}/${settings.model.id}` : "";
  const selectedOption = settings?.models.find(option => option.selector === selector);
  const unavailable = settings !== undefined && !settings.runtimeSupported;

  return <details className="runtime-credentials" open={false}>
    <summary>{zh ? "AI 润色" : "AI polish"}{preview && marks ? (zh ? " · 演示" : " · Demo") : ""}</summary>
    {!settings
      ? error ? <p role="alert">{error}</p> : <p className="small muted">{zh ? "正在读取设置…" : "Loading settings…"}</p>
      : <>
        <p className="small muted">{zh
          ? "点击发送按钮旁的 AI 按钮润色输入框文本；结果由你在弹窗中确认后才会替换草稿，不会自动发送。"
          : "Use the AI button next to Send to polish the draft; the result replaces the input only after you confirm it, and never sends automatically."}</p>
        <label className="polish-setting-row">
          <input
            type="checkbox"
            checked={settings.enabled}
            disabled={busy}
            onChange={event => void save({ enabled: event.target.checked })}
          />
          <span>{zh ? "启用 AI 润色" : "Enable AI polish"}</span>
        </label>
        <label className="polish-setting-row">
          <span>{zh ? "润色模型" : "Polish model"}</span>
          <AppSelect
            aria-label={zh ? "润色模型" : "Polish model"}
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
          ? <p role="status">{zh ? "当前 Runtime 不支持 AI 润色，请升级 Runtime。" : "This Runtime does not support AI polish. Upgrade the Runtime."}</p>
          : null}
        {settings.unavailableReason ? <p role="status">{settings.unavailableReason}</p> : null}
        {settings.enabled && !settings.model && !unavailable
          ? <p role="status">{zh ? "请选择一个润色模型。" : "Select a polish model."}</p>
          : null}
        <label className="polish-prompt-field">
          <span>
            {zh ? "润色提示词" : "Polish prompt"}
            {settings.systemPromptOverridden ? ` · ${zh ? "自定义" : "Custom"}` : ` · ${zh ? "默认" : "Default"}`}
          </span>
          <textarea
            aria-label={zh ? "润色提示词" : "Polish prompt"}
            rows={7}
            value={promptDraft}
            disabled={busy}
            onChange={event => setPromptDraft(event.target.value)}
          />
        </label>
        <div className="polish-prompt-actions">
          <button
            type="button"
            className="btn small outline"
            disabled={busy || !promptDraft.trim() || promptDraft.trim() === settings.systemPrompt}
            onClick={() => void save({ systemPrompt: promptDraft })}
          >
            {zh ? "保存提示词" : "Save prompt"}
          </button>
          <button
            type="button"
            className="btn small outline"
            disabled={busy || !settings.systemPromptOverridden}
            onClick={() => void save({ systemPrompt: null })}
          >
            {zh ? "恢复默认" : "Reset to default"}
          </button>
        </div>
        {error ? <p role="alert">{error}</p> : null}
      </>}
  </details>;
}
