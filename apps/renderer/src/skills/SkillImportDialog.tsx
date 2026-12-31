import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SkillImportFile, StudioClient } from "@omp-studio/client-contract";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { usePreviewMode } from "../preview/PreviewContext";
import { PREVIEW_SKILL_IMPORT } from "../preview/skillImportPreview";
import "./skillImport.css";

function previewMeta(files: readonly SkillImportFile[]): { name: string; description: string } {
  const content = files.find(file => file.path === "SKILL.md")?.content ?? "";
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  const block = match?.[1] ?? "";
  const field = (key: string) => new RegExp(`^\\s*${key}\\s*:\\s*(.+)$`, "m").exec(block)?.[1]?.trim().replace(/^["']|["']$/g, "") ?? "";
  return { name: field("name"), description: field("description") };
}

export function SkillImportDialog({ client, existingNames, onImported, onClose }: {
  client: StudioClient;
  existingNames: readonly string[];
  onImported(name: string): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  const { preview, marks } = usePreviewMode();
  const doc = useSurfaceDocument();
  const titleId = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const [sourceName, setSourceName] = useState<string>();
  const [files, setFiles] = useState<readonly SkillImportFile[]>();
  const [enabled, setEnabled] = useState(true);
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [demoNotice, setDemoNotice] = useState<string>();
  useLayoutEffect(() => {
    const previous = doc.activeElement as HTMLElement | null;
    cancel.current?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, [doc]);

  const meta = files ? previewMeta(files) : undefined;
  const name = meta?.name || sourceName || "";
  const conflict = !preview && files !== undefined && existingNames.includes(name);
  const desktop = globalThis.ompStudioChrome?.importSkill;

  const pick = async () => {
    setError(undefined);
    setDemoNotice(undefined);
    if (preview) {
      setSourceName(PREVIEW_SKILL_IMPORT.sourceName);
      setFiles(PREVIEW_SKILL_IMPORT.files);
      setOverwrite(false);
      if (marks) setDemoNotice(t("capabilities.importSkillDemo"));
      return;
    }
    if (desktop === undefined) {
      setError(t("capabilities.importSkillDesktopUnavailable"));
      return;
    }
    setBusy(true);
    try {
      const result = await desktop();
      if (!result.ok) setError(result.message);
      else if (!result.cancelled && result.files) {
        setSourceName(result.sourceName);
        setFiles(result.files);
        setOverwrite(false);
      }
    } catch (failure) {
      setError(hostErrorMessage(failure, t("capabilities.importSkillFailed")));
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!files) return;
    setBusy(true);
    setError(undefined);
    try {
      if (!preview) {
        const handle = await client.command("skills.import", {
          ...(sourceName !== undefined ? { sourceName } : {}),
          files, enabled, overwrite,
        });
        await waitReceipt(client, handle.requestId);
      }
      onImported(name);
      if (preview && marks) setDemoNotice(t("capabilities.importSkillDemoImported"));
      else onClose();
    } catch (failure) {
      setError(hostErrorMessage(failure, t("capabilities.importSkillFailed")));
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="modal-backdrop" onMouseDown={busy ? undefined : onClose}>
      <section className="modal skill-import-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}
        onMouseDown={event => event.stopPropagation()} onKeyDown={event => {
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (!busy) onClose(); }
          if (event.key === "Tab") {
            const controls = event.currentTarget.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button:enabled, input:enabled");
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (!first || !last) event.preventDefault();
            else if (event.shiftKey && doc.activeElement === first) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && doc.activeElement === last) { event.preventDefault(); first.focus(); }
          }
        }}>
        <div className="si-head">
          <span className="si-icon" aria-hidden="true"><Icon name="plus" /></span>
          <h2 id={titleId}>{t("capabilities.importSkill")}</h2>
        </div>
        <p className="si-hint">{t("capabilities.importSkillPickHint")}</p>
        <div className="si-pick-row">
          <button type="button" className="btn outline" disabled={busy} onClick={() => void pick()}>
            <Icon name="folder-open" extra="sm" />{t("capabilities.importSkillPick")}
          </button>
          {preview && marks ? <span className="chip gray xs">{t("skills.previewBadge")}</span> : null}
        </div>
        {files ? <div className="si-details">
          {demoNotice ? <p className="si-demo" role="status">{demoNotice}</p> : null}
          <dl className="si-facts">
            <div><dt>{t("capabilities.importSkillName")}</dt><dd>{name || "—"}</dd></div>
            <div><dt>{t("capabilities.importSkillDescription")}</dt><dd>{meta?.description || "—"}</dd></div>
            <div><dt>{t("capabilities.importSkillFiles")}</dt><dd>{files.map(file => file.path).join(", ")}</dd></div>
          </dl>
          <label className="si-check"><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} />{t("capabilities.importSkillEnabled")}</label>
          {conflict ? <>
            <p className="si-conflict" role="alert">{t("capabilities.importSkillConflict", { name })}</p>
            <label className="si-check"><input type="checkbox" checked={overwrite} onChange={event => setOverwrite(event.target.checked)} />{t("capabilities.importSkillOverwrite")}</label>
          </> : null}
        </div> : null}
        {error ? <p className="si-error" role="alert">{error}</p> : null}
        <div className="dk-actions">
          <button ref={cancel} className="btn outline" type="button" disabled={busy} onClick={onClose}>{t("common.cancel")}</button>
          <button className="btn primary" type="button" disabled={busy || !files || (conflict && !overwrite)} onClick={() => void submit()}>
            <Icon name="plus" extra="xs" />{t(busy ? "capabilities.importSkillImporting" : "capabilities.importSkillSubmit")}
          </button>
        </div>
      </section>
    </div>, doc.body,
  );
}
