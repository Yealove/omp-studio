import { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { DEFAULT_WEB_PORT, type WebStatus } from "../../../desktop/src/web/shared";
import { webAccessPreview } from "../preview/webAccessPreview";
import { updateControlState } from "./controlState";
import { useWebAccessUi } from "./WebAccessContext";
import { WebControlBar, type WebControlHolder } from "./WebControlBar";
import "./web.css";

export function WebAccess() {
  const api = globalThis.ompStudioWebAccess;
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview, marks } = usePreviewMode();
  const [state, setState] = useState<WebStatus>();
  const { open, setOpen, visible } = useWebAccessUi();
  const [pair, setPair] = useState<{
    url: string;
    expiresAt: number;
    qr: string;
  }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [previewRemoved, setPreviewRemoved] = useState<string[]>([]);
  const [previewNames, setPreviewNames] = useState<Record<string, string>>({});
  const [previewControl, setPreviewControl] = useState(false);
  const [editingDevice, setEditingDevice] = useState<string | null>(null);
  const [deviceDraft, setDeviceDraft] = useState("");
  const [portDraft, setPortDraft] = useState(String(DEFAULT_WEB_PORT));
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);
  const refresh = () => api?.status().then(setState);
  useEffect(() => {
    if (!api) return;
    void refresh()?.catch(() => {});
    return api.onControl((control) =>
      setState((current) => (current ? { ...current, control } : current)),
    );
  }, [api]);
  useEffect(() => {
    if (open) void refresh()?.catch(() => {});
  }, [open]);
  useEffect(() => {
    if (state) updateControlState(state.control, state.deviceId);
  }, [state]);
  const fixture = webAccessPreview(zh);
  const model = preview
    ? {
        ...fixture,
        devices: fixture.devices
          .filter((device) => !previewRemoved.includes(device.id))
          .map((device) => ({
            ...device,
            name: previewNames[device.id] ?? device.name,
          })),
      }
    : state;
  useEffect(() => {
    if (model?.port !== undefined) setPortDraft(String(model.port));
  }, [model?.port]);
  if (!api && !preview) return null;
  const portValue = Number(portDraft);
  const portValid = Number.isInteger(portValue) && portValue >= 1 && portValue <= 65535;
  const applyListen = (input?: { ip?: string; port?: number }): void => {
    void run(() => preview ? Promise.resolve() : api!.listen(input));
  };
  const controlling = preview
    ? previewControl
    : state?.deviceId !== undefined && model?.control.owner?.id === state.deviceId;
  const controlLabel = controlling
    ? zh ? "此设备正在控制" : "You have control"
    : model?.control.owner
      ? zh ? `${model.control.owner.name} 正在控制` : `${model.control.owner.name} has control`
      : zh ? "可接管工作台" : "Workbench available";
  const holder: WebControlHolder = controlling
    ? { kind: "self" }
    : model?.control.owner ? { kind: "other", name: model.control.owner.name } : { kind: "free" };
  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    setError("");
    setBusy(true);
    try {
      await action();
      if (!preview) await refresh();
      return true;
    } catch (cause) {
      setError(
        zh
          ? "操作未完成，请检查主机连接后重试。"
          : "The action did not complete. Check the Host connection and try again.",
      );
      return false;
    } finally {
      setBusy(false);
    }
  };
  const beginRename = (device: WebStatus["devices"][number]): void => {
    setEditingDevice(device.id);
    setDeviceDraft(device.name);
  };
  const cancelRename = (): void => {
    setEditingDevice(null);
    setDeviceDraft("");
  };
  const saveRename = async (device: WebStatus["devices"][number]): Promise<void> => {
    const name = deviceDraft.trim();
    if (!name || name === device.name) {
      cancelRename();
      return;
    }
    const saved = await run(() =>
      preview
        ? Promise.resolve(
            setPreviewNames((previous) => ({ ...previous, [device.id]: name })),
          )
        : api!.rename(device.id, name),
    );
    if (saved) cancelRename();
  };
  const takeControl = () => {
    void run(() => preview ? Promise.resolve(setPreviewControl(true)) : api!.takeControl());
  };
  return (
    <>
      {visible && <WebControlBar
        holder={holder}
        demo={preview && marks}
        busy={busy}
        onTakeControl={takeControl}
        manageOpen={open}
        onManage={() => setOpen(!open)}
        authorizationUrl={model?.control.authorizationUrl}
      />}
      {open && (
        <div className="web-dialog-backdrop" onClick={() => setOpen(false)}>
          <section
            className="web-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="web-access-title"
            onClick={(event) => event.stopPropagation()}
          >
            <header>
              <h2 id="web-access-title">
                {zh ? "连接你的设备" : "Connect your devices"}
              </h2>
              <button
                onClick={() => setOpen(false)}
                aria-label={zh ? "关闭" : "Close"}
              >
                ×
              </button>
            </header>
            <p className="web-help">
              {zh
                ? "默认监听所有网卡（0.0.0.0）并固定端口。已配对设备共享项目与会话；每次由一个设备控制写入和终端。"
                : "Listens on all interfaces (0.0.0.0) with a fixed port. Paired devices share projects and conversations; one device controls changes and terminal input at a time."}
            </p>
            <div className="web-dialog-control">
              <span className="web-control-dot" data-state={holder.kind} aria-hidden="true" />
              <span>{controlLabel}</span>
              {!controlling && <button disabled={busy} onClick={takeControl}>{zh ? "接管" : "Take control"}</button>}
              {model?.control.authorizationUrl && <a href={model.control.authorizationUrl} target="_blank" rel="noopener noreferrer">{zh ? "完成登录" : "Complete sign-in"}</a>}
            </div>
            {!globalThis.OMP_STUDIO_WEB_ENTRY && (
              <>
                <div className="web-address-row">
                  <span>{zh ? "本机" : "Local"}</span>
                  {model?.origin
                    ? <a href={model.origin} target="_blank" rel="noreferrer">{model.origin}</a>
                    : <span>{zh ? "生成配对码后开启" : "Starts when you generate a pairing code"}</span>}
                </div>
                <div className="web-address-row">
                  <span>{zh ? "所有网卡" : "All interfaces"}</span>
                  {model && !model.secure && model.ip === "0.0.0.0" ? (
                    <span className="web-address-links">
                      {model.addresses.length
                        ? model.addresses.map((ip) => (
                            <a
                              key={ip}
                              href={`http://${ip}:${model.port}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {`http://${ip}:${model.port}`}
                            </a>
                          ))
                        : (zh ? "未检测到局域网地址" : "No LAN address detected")}
                    </span>
                  ) : (
                    <span>
                      {zh
                        ? "选择地址以启用 HTTPS"
                        : "Select an address to enable HTTPS"}
                    </span>
                  )}
                </div>
                <div className="web-address-row">
                  <span>{zh ? "端口" : "Port"}</span>
                  <form
                    className="web-port-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (portValid) applyListen({ port: portValue });
                    }}
                  >
                    <input
                      className="input"
                      type="number"
                      min={1}
                      max={65535}
                      value={portDraft}
                      aria-label={zh ? "监听端口" : "Listen port"}
                      disabled={busy || !model}
                      onChange={(event) => setPortDraft(event.target.value)}
                    />
                    <button
                      type="submit"
                      disabled={busy || !model || !portValid || portValue === model?.port}
                    >
                      {zh ? "应用端口" : "Apply port"}
                    </button>
                  </form>
                </div>
                <div className="web-address-buttons">
                  <button
                    disabled={busy || !model}
                    onClick={() => applyListen({ ip: "0.0.0.0", ...(portValid ? { port: portValue } : {}) })}
                  >
                    {zh ? "监听所有网卡（HTTP）" : "Listen on all interfaces (HTTP)"}
                  </button>
                  {model?.addresses.map((ip) => (
                    <button
                      key={ip}
                      disabled={busy}
                      onClick={() => applyListen({ ip, ...(portValid ? { port: portValue } : {}) })}
                    >
                      {zh ? `${ip}（HTTPS）` : `${ip} (HTTPS)`}
                    </button>
                  ))}
                  <button
                    disabled={busy || !model}
                    onClick={() => applyListen({ ip: "127.0.0.1", ...(portValid ? { port: portValue } : {}) })}
                  >
                    {zh ? "仅限本机" : "Loopback only"}
                  </button>
                </div>
                {model?.fingerprint && (
                  <>
                    <p className="web-help">
                      {zh
                        ? "在另一台设备上信任 CA 证书，并核对指纹。"
                        : "Trust the CA certificate on the other device and verify its fingerprint."}
                    </p>
                    <code className="web-fingerprint">{model.fingerprint}</code>
                    <button
                      onClick={() => {
                        void run(() =>
                          preview
                            ? Promise.resolve()
                            : api!.exportCertificate(),
                        );
                      }}
                    >
                      {zh ? "导出 CA 证书" : "Export CA certificate"}
                    </button>
                  </>
                )}
                <button
                  className="web-primary"
                  disabled={busy}
                  onClick={() => {
                    void run(async () => {
                      if (!preview) setPair(await api!.pair());
                    });
                  }}
                >
                  {zh ? "生成一次性配对码" : "Generate a pairing code"}
                </button>
                {pair && (
                  <div className="web-pair-code">
                    <img
                      src={pair.qr}
                      alt={zh ? "配对二维码" : "Pairing QR code"}
                    />
                    <div>
                      <p>
                        {zh
                          ? "请在 60 秒内打开链接或扫码"
                          : "Open this link or scan within 60 seconds"}
                      </p>
                      <a href={pair.url} target="_blank" rel="noreferrer">
                        {pair.url}
                      </a>
                    </div>
                  </div>
                )}
              </>
            )}
            <h3>{zh ? "已授权设备" : "Authorized devices"}</h3>
            <div className="web-devices">
              {model?.devices.length ? (
                model.devices.map((device) => {
                  const editing = editingDevice === device.id;
                  const draft = deviceDraft.trim();
                  return (
                    <div key={device.id} className="web-device-row">
                      {editing ? (
                        <>
                          <input
                            className="web-device-name-input"
                            aria-label={zh ? "设备名称" : "Device name"}
                            autoFocus
                            value={deviceDraft}
                            onChange={(event) => setDeviceDraft(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                void saveRename(device);
                              } else if (event.key === "Escape") {
                                event.preventDefault();
                                cancelRename();
                              }
                            }}
                          />
                          <button
                            disabled={busy || !draft || draft === device.name}
                            onClick={() => void saveRename(device)}
                          >
                            {zh ? "保存" : "Save"}
                          </button>
                          <button disabled={busy} onClick={cancelRename}>
                            {zh ? "取消" : "Cancel"}
                          </button>
                        </>
                      ) : (
                        <>
                          <span className="web-device-name" title={device.name}>
                            {device.name}
                          </span>
                          <time>
                            {new Date(device.lastSeenAt).toLocaleDateString(
                              resolvedLanguage,
                            )}
                          </time>
                          <button
                            disabled={busy}
                            aria-label={zh ? `修改名称：${device.name}` : `Rename ${device.name}`}
                            onClick={() => beginRename(device)}
                          >
                            {zh ? "修改名称" : "Rename"}
                          </button>
                          <button
                            disabled={busy}
                            onClick={() => {
                              void run(() =>
                                preview
                                  ? Promise.resolve(
                                      setPreviewRemoved((previous) => [
                                        ...previous,
                                        device.id,
                                      ]),
                                    )
                                  : api!.revoke(device.id),
                              );
                            }}
                          >
                            {zh ? "撤销" : "Revoke"}
                          </button>
                        </>
                      )}
                    </div>
                  );
                })
              ) : (
                <p className="web-help">
                  {zh ? "尚未配对浏览器" : "No browsers paired yet"}
                </p>
              )}
            </div>
            {error && <p role="alert">{error}</p>}
          </section>
        </div>
      )}
    </>
  );
}
