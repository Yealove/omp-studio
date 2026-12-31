import { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { SettingRow, SettingSection, Switch } from "../settings/SettingRow";
import { useWebAccessUi } from "./WebAccessContext";

export function WebAccessSettings() {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview } = usePreviewMode();
  const { visible, setVisible, setOpen, position, setPosition } = useWebAccessUi();
  const api = globalThis.ompStudioWebAccess;
  const webEntry = globalThis.OMP_STUDIO_WEB_ENTRY === true;
  const available = preview || Boolean(api);
  const editablePassword =
    !webEntry && typeof api?.setPassword === "function";
  const reason = zh ? "连接共享 Host 后可用。" : "Available when connected to a shared Host.";
  const [configured, setConfigured] = useState(false);
  const [editing, setEditing] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!api) return;
    let alive = true;
    void api
      .status()
      .then((status) => {
        if (alive) setConfigured(status.password === true);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [api]);

  const openEditor = () => {
    setPassword("");
    setError("");
    setEditing(true);
  };
  const errorText = (cause: unknown): string => {
    const message = cause instanceof Error ? cause.message : String(cause);
    if (message.includes("Unknown Web access action"))
      return zh
        ? "桌面端主进程仍是旧版本，请完全退出桌面端后重新启动。"
        : "The desktop main process is still the old build. Quit the desktop app completely and start it again.";
    return message;
  };
  const save = async () => {
    if (!api || typeof api.setPassword !== "function") return;
    setBusy(true);
    setError("");
    try {
      await api.setPassword(password);
      setConfigured(true);
      setEditing(false);
      setPassword("");
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  const clear = async () => {
    if (!api || typeof api.setPassword !== "function") return;
    setBusy(true);
    setError("");
    try {
      await api.setPassword(null);
      setConfigured(false);
      setPassword("");
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return <SettingSection title={zh ? "Web 访问" : "Web access"}>
    <SettingRow
      label={zh ? "设备与控制权" : "Devices and control"}
      desc={zh ? "管理配对设备、所有网卡监听（默认 0.0.0.0）、固定端口与当前控制权。隐藏控制条后仍可从这里打开。" : "Manage paired devices, all-interface listening (0.0.0.0 by default), the fixed port and control. This entry remains available when the control bar is hidden."}
      source={available ? null : "unavailable"}
      {...(!available ? { reason } : {})}
    >
      <button type="button" className="btn small outline" disabled={!available} onClick={() => setOpen(true)}>{zh ? "管理 Web 访问" : "Manage Web access"}</button>
    </SettingRow>
    <SettingRow
      label={zh ? "访问密码" : "Access password"}
      desc={
        webEntry
          ? zh ? "密码在桌面端的 Web 访问设置中管理。" : "Manage the password in the desktop app's Web access settings."
          : configured
            ? zh ? "已设置。浏览器可直接用密码登录；修改或清除会断开密码登录的设备。" : "Set. Browsers can sign in with the password; changing or clearing it signs out password devices."
            : zh ? "未设置。浏览器仍需一次性配对码；设置后可直接用密码登录。" : "Not set. Browsers still need a one-time pairing code; set a password to sign in directly."
      }
      source={null}
    >
      <div className="web-password-controls">
        <span className={`web-password-state${configured ? " is-on" : ""}`}>
          {configured ? (zh ? "已设置" : "Set") : (zh ? "未设置" : "Not set")}
        </span>
        {editablePassword ? (
          <>
            <button type="button" className="btn small outline" disabled={busy} onClick={openEditor}>
              {configured ? (zh ? "修改密码" : "Change password") : (zh ? "设置密码" : "Set password")}
            </button>
            {configured && <button type="button" className="btn small outline" disabled={busy} onClick={() => void clear()}>{zh ? "清除密码" : "Clear password"}</button>}
          </>
        ) : null}
        {!webEntry && api && !editablePassword ? (
          <span className="muted small">{zh ? "重启桌面端后可用" : "Restart the desktop app"}</span>
        ) : null}
      </div>
    </SettingRow>
    {error && !editing && <p className="muted small" role="alert">{error}</p>}
    <SettingRow
      label={zh ? "显示 Web 控制条" : "Show Web control bar"}
      desc={zh ? "默认停靠在工作台下方。拖动手柄可自由移动，位置保存在当前设备。" : "Docked below the workbench by default. Drag the handle to move it; the position is saved on this device."}
      source={visible ? "user" : "default"}
    >
      <Switch label={zh ? "显示 Web 控制条" : "Show Web control bar"} checked={visible} disabled={!available} onChange={setVisible} />
    </SettingRow>
    {position && <SettingRow label={zh ? "控制条位置" : "Control bar position"} desc={zh ? "回到底部后，控制条为审批和输入区保留独立空间。" : "Dock at the bottom to reserve space for approvals and message input."}>
      <button type="button" className="btn small outline" onClick={() => setPosition(null)}>{zh ? "回到底部" : "Dock at bottom"}</button>
    </SettingRow>}
    {editing && (
      <div className="web-dialog-backdrop" onClick={() => !busy && setEditing(false)}>
        <form
          className="web-dialog web-password-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="web-password-title"
          onClick={(event) => event.stopPropagation()}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <header>
            <h2 id="web-password-title">{zh ? "设置访问密码" : "Set access password"}</h2>
            <button type="button" onClick={() => setEditing(false)} disabled={busy} aria-label={zh ? "关闭" : "Close"}>×</button>
          </header>
          <label>
            {zh ? "访问密码（至少 8 个字符）" : "Access password (at least 8 characters)"}
            <input
              className="input web-password-input"
              autoFocus
              type="text"
              autoComplete="new-password"
              spellCheck={false}
              autoCapitalize="off"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          {error ? <p className="muted small" role="alert">{error}</p> : null}
          <button
            className="web-primary"
            type="submit"
            disabled={busy || password.length < 8}
          >
            {busy ? (zh ? "正在保存…" : "Saving…") : zh ? "保存密码" : "Save password"}
          </button>
        </form>
      </div>
    )}
  </SettingSection>;
}
