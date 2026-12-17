import type { CSSProperties } from "react";
import { Icon } from "../icons";
import { PreviewHtmlDemo } from "../preview/HtmlPreviewDemo";
import type { HtmlPreviewController } from "./useHtmlPreview";

const VIEWPORT_STYLE: CSSProperties = {};

export function HtmlPreview({
  controller,
  preview,
  zh,
  onLocate,
}: {
  controller: HtmlPreviewController;
  preview: boolean;
  zh: boolean;
  onLocate?: ((line?: number) => void) | undefined;
}) {
  if (preview) {
    return (
      <div className="html-preview is-demo">
        <div className="html-preview-viewport is-responsive" style={VIEWPORT_STYLE}>
          <PreviewHtmlDemo />
        </div>
      </div>
    );
  }
  const zoomStyle = { "--html-zoom": `${controller.zoom}%` } as CSSProperties;
  return (
    <div className="html-preview">
      {controller.needsPermission ? (
        <div className="html-permission" role="status">
          <Icon name="alert" extra="sm" />
          <div className="html-permission-copy">
            <strong>{zh ? "此文件包含 JavaScript" : "This file contains JavaScript"}</strong>
            <span>
              {zh
                ? "当前显示静态内容。运行后可使用页面交互；脚本仍限制在隔离沙箱中，不能访问 Studio 或外部网络。"
                : "Static content is shown now. Running enables page interactions inside the isolated sandbox; scripts cannot access Studio or the external network."
              }
            </span>
          </div>
          <div className="html-permission-actions">
            <button type="button" className="btn small outline" onClick={controller.allowOnce}>
              {zh ? "运行一次" : "Run once"}
            </button>
            <button type="button" className="btn small primary" onClick={controller.trustWorkspace}>
              {zh ? "信任此工作区" : "Trust this workspace"}
            </button>
          </div>
        </div>
      ) : null}
      {controller.error ? (
        <div className="file-banner is-error" role="alert">
          <Icon name="alert-c" extra="sm" />
          <span>{controller.error}</span>
        </div>
      ) : null}
      <div className="html-preview-stage">
        <div className={`html-preview-viewport is-${controller.viewport}`}>
          {controller.url ? (
            <iframe
              ref={controller.frameRef}
              key={controller.url}
              className="html-preview-frame"
              src={controller.url}
              title={zh ? "HTML 预览" : "HTML preview"}
              sandbox={controller.scriptsEnabled ? "allow-scripts" : ""}
              referrerPolicy="no-referrer"
              style={zoomStyle}
            />
          ) : (
            <div className="html-preview-empty">
              {controller.error ? (
                zh ? "预览尚未运行。请修正后重试。" : "Preview did not run. Fix the issue and retry."
              ) : (
                zh ? "正在准备 HTML 预览…" : "Preparing HTML preview…"
              )}
            </div>
          ) }
          {controller.loading ? <div className="html-preview-loading" aria-hidden="true"><span className="file-spinner" /></div> : null}
        </div>
      </div>
      {controller.diagnostics.length ? (
        <div className="html-diagnostics" role="log" aria-label={zh ? "运行信息" : "Run diagnostics"}>
          <header>
            <strong>{zh ? "运行信息" : "Run diagnostics"}</strong>
            <button type="button" className="btn small outline" onClick={controller.clearDiagnostics}>
              {zh ? "清空" : "Clear"}
            </button>
          </header>
          <ul>
            {controller.diagnostics.map((item, index) => (
              <li key={`${index}:${item.kind}:${item.message}`} className={`is-${item.kind}`}>
                <span>{item.kind === "resource" ? (zh ? "资源受限" : "Resource blocked") : "Error"}</span>
                <code>{item.message}</code>
                {item.line !== undefined && onLocate ? (
                  <button type="button" className="btn small outline" onClick={() => onLocate(item.line)}>
                    {zh ? "定位源码" : "Go to source"}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
