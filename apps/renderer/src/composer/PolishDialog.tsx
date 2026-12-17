import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import type { ComposerPolishResult } from "@omp-studio/client-contract";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import "./polish.css";

export interface PolishPending {
  readonly original: string;
  readonly result: Extract<ComposerPolishResult, { status: "polished" }>;
}

/** Confirmation card shown before a polished draft replaces the input text.
 *  Nothing changes until the user explicitly applies it; applying never sends. */
export function PolishDialog({
  pending,
  busy,
  onApply,
  onCancel,
}: {
  pending: PolishPending;
  busy?: boolean;
  onApply: (text: string) => void;
  onCancel: () => void;
}) {
  const document = useSurfaceDocument();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const titleId = useId();
  const dialogRef = useRef<HTMLElement | null>(null);
  const polished = pending.result.text.trim();

  useEffect(() => {
    dialogRef.current?.querySelector<HTMLButtonElement>("button[data-initial-focus]")?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onCancel]);

  return createPortal(
    <div className="modal-backdrop" role="presentation" onMouseDown={() => { if (!busy) onCancel(); }}>
      <section
        ref={dialogRef}
        className="modal polish-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onMouseDown={event => event.stopPropagation()}
      >
        <div className="modal-head" id={titleId}>
          <Icon name="sparkles" extra="sm" />
          <span>{zh ? "AI 润色" : "AI polish"}</span>
        </div>
        <div className="modal-body polish-body">
          <p>{zh
            ? "以下是润色后的草稿。确认后只会替换输入框文本，不会自动发送。"
            : "Here is the polished draft. Applying replaces the input text only; it never sends."}</p>
          {pending.result.reason ? <p className="polish-reason" role="note">{pending.result.reason}</p> : null}
          <section className="polish-block">
            <h4>{zh ? "原文" : "Original"}</h4>
            <pre className="polish-text">{pending.original}</pre>
          </section>
          <section className="polish-block is-suggested">
            <h4>{zh ? "润色后" : "Polished"}</h4>
            <pre className="polish-text">{polished}</pre>
          </section>
        </div>
        <div className="modal-foot polish-foot">
          <button type="button" className="btn outline" data-initial-focus="" disabled={busy} onClick={onCancel}>
            {zh ? "取消" : "Cancel"}
          </button>
          <button type="button" className="btn primary" disabled={busy || !polished} onClick={() => onApply(polished)}>
            {zh ? "采用润色" : "Apply polish"}
          </button>
        </div>
      </section>
    </div>,
    document.body,
  );
}
