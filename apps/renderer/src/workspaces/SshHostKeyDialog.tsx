import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import type { SshHostKeyRequest } from "../../../desktop/src/remote/shared";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { SshDialogHead } from "./sshParts";
import "./ssh.css";

export function SshHostKeyDialog({ request, onConfirm, onCancel }: { request: SshHostKeyRequest; onConfirm(): void; onCancel(): void }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    confirmButton.current?.focus();
    return () => { previous?.focus(); };
  }, []);
  return createPortal(<dialog ref={dialog} className="ssh-dialog" aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onCancel(); }}>
    <form onSubmit={event => { event.preventDefault(); onConfirm(); }}>
      <SshDialogHead icon="shield" titleId={titleId} title={zh ? "确认 SSH 主机密钥" : "Confirm SSH host key"}
        sub={<><code>{request.account ?? request.name}</code>{request.account ? <span className="ssh-tag">{request.name}</span> : null}</>}
        closeLabel={zh ? "取消连接" : "Cancel connection"} onClose={onCancel} />
      <div className="ssh-dialog-body">
        <p className="ssh-alert is-warn"><Icon name="alert" extra="sm" />{zh
          ? "系统 SSH 尚未信任此主机密钥。请通过可信渠道核对以下 SHA-256 指纹；确认后仅将核对过的密钥写入本机 known_hosts，不会关闭主机密钥校验。"
          : "System SSH has not trusted this host key yet. Verify the SHA-256 fingerprint(s) through a trusted channel; confirming only writes the verified key(s) to your local known_hosts and never disables host key verification."}</p>
        <ul className="ssh-host-key-list">
          {request.keys.map(key => <li key={`${key.host} ${key.type} ${key.fingerprint}`}>
            <div className="ssh-host-key-meta"><code>{key.host}</code><span className="ssh-tag">{key.type}</span></div>
            <code className="ssh-host-key-fp">{key.fingerprint}</code>
          </li>)}
        </ul>
        <p className="ssh-note"><Icon name="info" extra="sm" />{zh ? "指纹与预期不符时请取消连接，并核实服务器身份。" : "If the fingerprint does not match, cancel and verify the server identity."}</p>
      </div>
      <footer className="ssh-dialog-foot">
        <button type="button" className="btn outline" onClick={onCancel}>{zh ? "取消" : "Cancel"}</button>
        <button ref={confirmButton} className="btn primary">{zh ? "信任并连接" : "Trust & connect"}</button>
      </footer>
    </form>
  </dialog>, document.body);
}
