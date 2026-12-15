import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import type { ComposerPreflightResult } from "@omp-studio/client-contract";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import "./preflight.css";

export interface PreflightPending {
  readonly original: string;
  readonly result: Extract<ComposerPreflightResult, { status: "needs_context" }>;
}

/** Confirmation card shown before the model's suggested supplement is used.
 *  Nothing is sent or rewritten until the user explicitly chooses. */
export function PreflightDialog({
  pending,
  busy,
  onSendOriginal,
  onSendSuggested,
  onCancel,
}: {
  pending: PreflightPending;
  busy?: boolean;
  onSendOriginal: () => void;
  onSendSuggested: (text: string) => void;
  onCancel: () => void;
}) {
  const document = useSurfaceDocument();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const titleId = useId();
  const dialogRef = useRef<HTMLElement | null>(null);
  const suggested = pending.result.suggestedText?.trim();
  const canUseSuggestion = Boolean(suggested) && suggested !== pending.original.trim();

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
        className="modal preflight-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onMouseDown={event => event.stopPropagation()}
      >
        <div className="modal-head" id={titleId}>
          <Icon name="sparkles" extra="sm" />
          <span>{zh ? "发送前检查" : "Pre-send check"}</span>
        </div>
        <div className="modal-body preflight-body">
          <p>{zh
            ? "模型认为本次消息可能缺少具体目标。请确认后发送："
            : "The model thinks this message may be missing a concrete target. Review before sending:"}</p>
          <p className="preflight-reason" role="note">{pending.result.reason}</p>
          <section className="preflight-block">
            <h4>{zh ? "原文" : "Original"}</h4>
            <pre className="preflight-text">{pending.original}</pre>
          </section>
          {canUseSuggestion ? <section className="preflight-block is-suggested">
            <h4>{zh ? "建议补充" : "Suggested supplement"}</h4>
            <pre className="preflight-text">{suggested}</pre>
          </section> : null}
          {pending.result.questions?.length ? <section className="preflight-block">
            <h4>{zh ? "需要澄清" : "Needs clarification"}</h4>
            <ul className="preflight-questions">
              {pending.result.questions.map((question, index) => <li key={index}>{question}</li>)}
            </ul>
          </section> : null}
        </div>
        <div className="modal-foot preflight-foot">
          <button type="button" className="btn outline" data-initial-focus="" disabled={busy} onClick={onCancel}>
            {zh ? "取消" : "Cancel"}
          </button>
          <button type="button" className="btn outline" disabled={busy} onClick={onSendOriginal}>
            {zh ? "按原文发送" : "Send original"}
          </button>
          {canUseSuggestion ? <button type="button" className="btn primary" disabled={busy} onClick={() => onSendSuggested(suggested!)}>
            {zh ? "采用补充并发送" : "Use supplement & send"}
          </button> : null}
        </div>
      </section>
    </div>,
    document.body,
  );
}
