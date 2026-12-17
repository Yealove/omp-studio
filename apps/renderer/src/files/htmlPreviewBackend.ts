import type { HtmlPreviewHandle, HtmlPreviewOpenInput } from "../../../desktop/src/file-viewer-shared";

export async function openHtmlPreview(input: HtmlPreviewOpenInput, zh: boolean): Promise<HtmlPreviewHandle> {
  if (globalThis.OMP_STUDIO_WEB_ENTRY) {
    const open = globalThis.ompStudioWebAccess?.openHtmlPreview;
    if (!open) throw new Error(zh ? "此 Web 连接不支持 HTML 预览" : "This Web connection does not support HTML preview");
    return open(input);
  }
  const open = globalThis.ompStudioChrome?.files?.openHtml;
  if (!open) throw new Error(zh ? "此连接没有桌面 HTML 预览通道" : "Desktop HTML preview channel unavailable on this connection");
  return open(input);
}

export async function releaseHtmlPreview(id: string): Promise<void> {
  try {
    if (globalThis.OMP_STUDIO_WEB_ENTRY) {
      await globalThis.ompStudioWebAccess?.releaseHtmlPreview?.(id);
      return;
    }
    await globalThis.ompStudioChrome?.files?.releaseHtml?.(id);
  } catch {
    // Closing a view may race with process teardown; the main process releases it on teardown as well.
  }
}
