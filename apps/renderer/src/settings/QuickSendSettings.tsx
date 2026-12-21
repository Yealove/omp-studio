import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { QUICK_SEND_MAX_LENGTH, QUICK_SEND_MAX_PHRASES } from "../composer/quickSend";
import { SettingSection } from "./SettingRow";
import type { SettingsCtl } from "./tabs";

export function QuickSendSettings({ ctl }: { ctl: SettingsCtl }) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const stored = ctl.app.quickSendPhrases;
  const phrases = stored ?? [zh ? "继续" : "Continue"];
  const update = (next: readonly string[]) => ctl.updateApp({ quickSendPhrases: next.slice(0, QUICK_SEND_MAX_PHRASES) });
  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= phrases.length) return;
    const next = [...phrases];
    [next[index], next[target]] = [next[target]!, next[index]!];
    update(next);
  };

  return (
    <SettingSection title={t("settings.interaction.quickSendTitle")} desc={t("settings.interaction.quickSendDesc")}>
      <div className="quick-send-settings" role="group" aria-label={t("settings.interaction.quickSendTitle")}>
        {phrases.map((phrase, index) => (
          <div className="quick-send-row" key={index}>
            <div className="quick-send-move">
              <button
                type="button"
                className="icon-btn small"
                disabled={index === 0}
                aria-label={`${t("settings.interaction.quickSendMoveUp")} ${index + 1}`}
                data-tip={t("common.moveUp")}
                onClick={() => move(index, -1)}
              >
                <Icon name="chevron-u" extra="sm" />
              </button>
              <button
                type="button"
                className="icon-btn small"
                disabled={index === phrases.length - 1}
                aria-label={`${t("settings.interaction.quickSendMoveDown")} ${index + 1}`}
                data-tip={t("common.moveDown")}
                onClick={() => move(index, 1)}
              >
                <Icon name="chevron-d" extra="sm" />
              </button>
            </div>
            <input
              className="input"
              type="text"
              maxLength={QUICK_SEND_MAX_LENGTH}
              value={phrase}
              aria-label={`${t("settings.interaction.quickSendTitle")} ${index + 1}`}
              placeholder={t("settings.interaction.quickSendPlaceholder")}
              onChange={event => {
                const next = [...phrases];
                next[index] = event.target.value;
                update(next);
              }}
            />
            <button
              type="button"
              className="icon-btn small"
              aria-label={`${t("settings.interaction.quickSendRemove")} ${index + 1}`}
              data-tip={t("settings.interaction.quickSendRemove")}
              onClick={() => update(phrases.filter((_, itemIndex) => itemIndex !== index))}
            >
              <Icon name="x" extra="sm" />
            </button>
          </div>
        ))}
        <div className="quick-send-actions">
          {phrases.length < QUICK_SEND_MAX_PHRASES ? (
            <button type="button" className="btn small outline" onClick={() => update([...phrases, ""])}>
              {t("settings.interaction.quickSendAdd")}
            </button>
          ) : null}
          {stored !== null ? (
            <button type="button" className="btn small outline" onClick={() => ctl.resetApp(["quickSendPhrases"])}>
              {t("settings.interaction.quickSendReset")}
            </button>
          ) : null}
        </div>
      </div>
    </SettingSection>
  );
}
