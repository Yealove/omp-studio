import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CommandBlock, commandShell } from "../../conversation/CommandBlock";
import { graphicFormat } from "../../graphics/graphic-types";
import { HighlightedCode } from "../../highlight/HighlightedCode";
import { normalizeHighlightLanguage } from "../../highlight/languages";
import { HIGHLIGHT_MAX_UNITS } from "../../highlight/protocol";
import { useI18n } from "../../i18n";
import { Icon } from "../../icons";
import { performanceOptions } from "../../performanceOptions";
import type { ContentPolicy } from "../types";
import { CopyControl } from "./CopyControl";
import { HtmlSnippetPreview } from "./HtmlSnippetPreview";
import { MediaBlockView } from "./MediaBlockView";

const FOLD_LINES = 40;
function filename(meta: string) {
  const field = /(?:^|\s)(?:file(?:name)?|title|path)=(?:"([^"]+)"|'([^']+)'|([^\s]+))/i.exec(meta);
  return field?.[1] ?? field?.[2] ?? field?.[3] ?? (/^\S+\.\w+$/.test(meta) ? meta : undefined);
}

export const CodeBlockView = memo(function CodeBlockView({ language, code, meta, streaming, policy }: {
  language: string; code: string; meta: string; streaming: boolean; policy: ContentPolicy;
}) {
  const { t } = useI18n();
  const [wrap, setWrap] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [preview, setPreview] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [reservedHeight, setReservedHeight] = useState(0);
  const codeRef = useRef<HTMLDivElement>(null);
  const text = code.replace(/\n$/, "");
  const name = filename(meta);
  const languageId = language.toLowerCase();
  const canPreview = policy.interactive && policy.htmlPreview === true && !streaming && (languageId === "html" || languageId === "htm");
  const showingPreview = canPreview && preview;
  const isFullscreen = showingPreview && fullscreen;
  const previewTip = t(showingPreview ? "content.source" : "content.previewHtml");
  const fullscreenTip = t(isFullscreen ? "content.exitFullscreen" : "content.fullscreenPreview");
  useEffect(() => {
    if (!showingPreview && fullscreen) setFullscreen(false);
  }, [showingPreview, fullscreen]);
  useEffect(() => {
    if (!isFullscreen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setFullscreen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isFullscreen]);
  useLayoutEffect(() => {
    if (!isFullscreen) return;
    const node = codeRef.current as (HTMLDivElement & { showPopover?: () => void; hidePopover?: () => void }) | null;
    if (!node || typeof node.showPopover !== "function" || !node.hasAttribute("popover")) return;
    try {
      node.showPopover();
    } catch {
      return;
    }
    return () => {
      try {
        if (node.matches(":popover-open")) node.hidePopover?.();
      } catch {
        // Older engines without the Popover API simply keep the fixed overlay until unmount.
      }
    };
  }, [isFullscreen]);
  if (!policy.interactive) return <pre className="codeblock md-code-pre"><code>{code}</code></pre>;
  const terminal = policy.terminal && commandShell(languageId);
  const lines = text.split("\n").length;
  const fold = !streaming && lines > FOLD_LINES;
  const grammar = normalizeHighlightLanguage(languageId);
  const wrapTip = t(wrap ? "content.noWrap" : "content.wrap");
  const foldTip = expanded ? t("content.fold") : t("content.unfold", { count: lines });
  const togglePreview = () => {
    setPreview(current => !current);
    if (showingPreview) setFullscreen(false);
  };
  const reserveInlineHeight = () => {
    const node = codeRef.current;
    if (!node) return;
    const style = getComputedStyle(node);
    const marginBlock = (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0);
    setReservedHeight(node.getBoundingClientRect().height + marginBlock);
  };
  const toggleFullscreen = () => {
    if (!showingPreview) {
      reserveInlineHeight();
      setPreview(true);
      setFullscreen(true);
      return;
    }
    if (!fullscreen) reserveInlineHeight();
    setFullscreen(current => !current);
  };
  const frame = <div ref={codeRef}
    className={"md-code code-block" + (terminal ? " md-command" : "") + (wrap && !showingPreview ? " is-wrapped" : "") + (fold && !expanded && !showingPreview ? " is-folded" : "") + (isFullscreen ? " is-fullscreen" : "")}
    popover={isFullscreen ? "manual" : undefined}
    role={isFullscreen ? "dialog" : undefined}
    aria-modal={isFullscreen ? true : undefined}
    aria-label={isFullscreen ? t("content.fullscreenPreview") : undefined}
    data-shell={terminal ? languageId : undefined}>
    <div className="md-code-head">
      <span className="md-code-lang">{language || "text"}</span>
      {name && <span className="md-code-file" title={name}>{name}</span>}
      <div className="md-code-tools">
        {streaming && <span className="md-code-hint">{t("content.streaming")}</span>}
        {terminal && <CommandBlock language={languageId} text={text} streaming={streaming} />}
        {canPreview && <button type="button" className="icon-btn" aria-label={previewTip} data-tip={previewTip} aria-pressed={showingPreview}
          onClick={togglePreview}><Icon name={showingPreview ? "code" : "eye"} extra="sm" /></button>}
        {canPreview && <button type="button" className="icon-btn" aria-label={fullscreenTip} data-tip={fullscreenTip} aria-pressed={isFullscreen}
          onClick={toggleFullscreen}><Icon name={isFullscreen ? "contract" : "expand"} extra="sm" /></button>}
        {fold && !showingPreview && <button type="button" aria-label={foldTip} aria-expanded={expanded} data-tip={foldTip}
          className="icon-btn" onClick={() => setExpanded(!expanded)}><Icon name={expanded ? "chevron-u" : "chevron-d"} extra="sm" /></button>}
        {!showingPreview && <button type="button" className="icon-btn" aria-label={wrapTip} data-tip={wrapTip} aria-pressed={wrap}
          onClick={() => setWrap(!wrap)}><Icon name="wrap" extra="sm" /></button>}
        <CopyControl value={text} label={t(terminal ? "content.copyCommand" : "content.copyCode")} disabled={streaming} />
      </div>
    </div>
    {showingPreview
      ? <HtmlSnippetPreview html={text} />
      : <pre className="codeblock md-code-pre">
        {grammar && performanceOptions.highlightWorker && code.length <= HIGHLIGHT_MAX_UNITS
          ? <HighlightedCode language={grammar} code={code} streaming={streaming} />
          : <code className={language ? "language-" + language : undefined}>{code}</code>}
      </pre>}
    {fold && !expanded && !showingPreview && <button type="button" className="md-show-lines" onClick={() => setExpanded(true)}>
      <Icon name="chevron-d" extra="sm" />{foldTip}
    </button>}
  </div>;
  const kind = graphicFormat("graphic." + languageId);
  if (!kind || (streaming && kind !== "svg")) {
    if (!canPreview) return frame;
    return <div className={"md-code-host" + (isFullscreen && reservedHeight > 0 ? " is-fullscreen-host" : "")}
      style={isFullscreen && reservedHeight > 0 ? { height: reservedHeight } : undefined}>{frame}</div>;
  }
  return <MediaBlockView kind={kind} code={text} streaming={streaming} frame={frame} />;
});
