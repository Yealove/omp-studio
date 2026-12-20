import { useI18n } from "../../i18n";
import { PreviewHtmlDemo } from "../../preview/HtmlPreviewDemo";
import { usePreviewMode } from "../../preview/PreviewContext";
import { useHtmlSnippetPreview } from "./useHtmlSnippetPreview";

export function HtmlSnippetPreview({ html }: { html: string }) {
  const { preview } = usePreviewMode();
  if (preview) {
    return (
      <div className="md-html-preview is-demo">
        <div className="md-html-preview-viewport">
          <PreviewHtmlDemo />
        </div>
      </div>
    );
  }
  return <LiveHtmlSnippetPreview html={html} />;
}

function LiveHtmlSnippetPreview({ html }: { html: string }) {
  const { t, resolvedLanguage } = useI18n();
  const preview = useHtmlSnippetPreview({ html, zh: resolvedLanguage === "zh" });
  return (
    <div className="md-html-preview">
      {preview.loading ? <div className="md-html-preview-status">{t("content.previewLoading")}</div> : null}
      {preview.error ? <div className="md-html-preview-status is-error" role="alert">{preview.error}</div> : null}
      {preview.url ? (
        <div className="md-html-preview-viewport">
          <iframe
            ref={preview.frameRef}
            key={preview.url}
            className="md-html-preview-frame"
            src={preview.url}
            title={t("content.previewHtml")}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
          />
        </div>
      ) : null}
      {preview.diagnostics.length ? (
        <div className="md-html-preview-diagnostics" role="log">
          <ul>
            {preview.diagnostics.map((item, index) => (
              <li key={`${index}:${item.kind}:${item.message}`} className={`is-${item.kind}`}>
                <span>{t(item.kind === "resource" ? "content.resourceBlocked" : "content.scriptError")}</span>
                <code>{item.message}</code>
              </li>
            ))}
          </ul>
          <button type="button" className="btn small ghost" onClick={preview.clearDiagnostics}>
            {t("content.clearDiagnostics")}
          </button>
        </div>
      ) : null}
    </div>
  );
}