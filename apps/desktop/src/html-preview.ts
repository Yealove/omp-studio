import { randomUUID } from "node:crypto";
import type { ClientTransport, WorkspaceId } from "@omp-studio/client-contract";
import type { HtmlPreviewHandle, HtmlPreviewOpenInput } from "./file-viewer-shared.js";
import { desktopText } from "./desktop-language-shared.js";

const MAX_HTML_BYTES = 8 * 1024 * 1024;
const MAX_RESOURCE_BYTES = 16 * 1024 * 1024;
const CHUNK_BYTES = 512 * 1024;

const RESOURCE_MIME: Record<string, string> = {
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  eot: "application/vnd.ms-fontobject",
  wasm: "application/wasm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  webm: "video/webm",
  m4a: "audio/mp4",
  aac: "audio/aac",
  mov: "video/quicktime",
  ogv: "video/ogg",
};

type QueryResponse =
  | { ok: true; result: unknown }
  | { ok: false; error: { message: string } };

export type HtmlPreviewQuery = (request: {
  queryName: string;
  input: Record<string, unknown>;
}) => Promise<QueryResponse>;

interface HtmlPreviewRun {
  id: string;
  ownerId: number | string;
  targetId: string | null;
  workspaceId: string;
  source: "workspace" | "system";
  entryPath: string;
  entryUrlPath: string;
  html: string;
  scriptsEnabled: boolean;
}

export interface HtmlPreviewResponse {
  status: number;
  headers: Record<string, string>;
  body?: Buffer | undefined;
}

const normalizeSlashes = (path: string) => path.replaceAll("\\", "/");
const normalizeUrlPath = (path: string) => normalizeSlashes(path).replace(/^\/+/, "");
export function encodePreviewUrlPath(path: string): string {
  return normalizeUrlPath(path).split("/").filter(Boolean).map(encodeURIComponent).join("/");
}

function extensionOf(path: string): string {
  const name = path.split("/").pop() ?? path;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function isHtmlEntry(path: string): boolean {
  const extension = extensionOf(path);
  return extension === "html" || extension === "htm";
}

function mimeFor(path: string): string | undefined {
  const extension = extensionOf(path);
  return Object.hasOwn(RESOURCE_MIME, extension) ? RESOURCE_MIME[extension] : undefined;
}

/** Rebuild an absolute system path from the URL path under the entry. */
function systemTarget(run: HtmlPreviewRun, relative: string): string {
  const entry = normalizeSlashes(run.entryPath);
  if (/^[A-Za-z]:\//.test(entry)) return relative;
  if (entry.startsWith("//")) return `//${relative.replace(/^\/+/, "")}`;
  if (entry.startsWith("/")) return `/${relative.replace(/^\/+/, "")}`;
  return relative;
}

/** Instrument rendered copies so script errors and failed local resources reach the viewer. */
const DIAGNOSTICS = `<script data-omp-html-preview>(function(){var post=function(message){try{parent.postMessage(message,"*")}catch(error){}};window.addEventListener("error",function(event){var target=event.target;if(target&&target!==window&&(target.src||target.href)){post({kind:"omp-html-resource-error",path:String(target.src||target.href)});return}post({kind:"omp-html-error",message:String(event.message||event.error||"Script error"),line:event.lineno||undefined})},true);window.addEventListener("unhandledrejection",function(event){post({kind:"omp-html-error",message:String(event.reason&&event.reason.message||event.reason||"Unhandled rejection")})});post({kind:"omp-html-ready"});})();</script>`;

function injectDiagnostics(html: string): string {
  const doctype = /<!doctype[^>]*>/i.exec(html);
  if (!doctype) return `${DIAGNOSTICS}${html}`;
  const end = doctype.index + doctype[0].length;
  return `${html.slice(0, end)}${DIAGNOSTICS}${html.slice(end)}`;
}

export class HtmlPreviewResources {
  private runs = new Map<string, HtmlPreviewRun>();

  constructor(
    private readonly transportFor: (targetId: string | null) => Pick<ClientTransport, "query">,
    private readonly urlBase: (run: Pick<HtmlPreviewRun, "id" | "entryUrlPath">) => string,
  ) {}

  private query(targetId: string | null): HtmlPreviewQuery {
    const transport = this.transportFor(targetId);
    return async request => transport.query(request as unknown as Parameters<typeof transport.query>[0]) as unknown as Promise<QueryResponse>;
  }

  async open(input: HtmlPreviewOpenInput, ownerId: number | string): Promise<HtmlPreviewHandle> {
    if (!input || typeof input !== "object") throw new Error(desktopText("无效的预览请求", "Invalid preview request"));
    if (typeof input.path !== "string" || !input.path || input.path.includes("\0")) throw new Error(desktopText("文件路径无效", "Invalid file path"));
    if (typeof input.html !== "string") throw new Error(desktopText("预览内容无效", "Invalid preview content"));
    if (Buffer.byteLength(input.html, "utf8") > MAX_HTML_BYTES) throw new Error(desktopText("文件超过内置 HTML 预览的 8 MiB 限制", "File exceeds the 8 MiB built-in HTML preview limit"));
    if (!isHtmlEntry(input.path)) throw new Error(desktopText("只能预览 HTML 文件", "Only HTML files can be previewed"));
    if (input.source !== undefined && input.source !== "system") throw new Error(desktopText("无效的文件来源", "Invalid file source"));
    if (typeof input.workspaceId !== "string") throw new Error(desktopText("无效的工作区", "Invalid workspace"));
    if (typeof input.scriptsEnabled !== "boolean") throw new Error(desktopText("无效的脚本设置", "Invalid script setting"));
    const source = input.source === "system" ? "system" : "workspace";
    if (source === "workspace" && !input.workspaceId) throw new Error(desktopText("无效的工作区", "Invalid workspace"));
    const query = this.query(input.targetId);
    const response = source === "system"
      ? await query({ queryName: "fs.file.inspect", input: { path: input.path } })
      : await query({ queryName: "workspace.file.inspect", input: { workspaceId: input.workspaceId as WorkspaceId, path: input.path } });
    if (!response.ok) throw new Error(response.error.message);
    const file = response.result as { path?: unknown; name?: unknown };
    if (!file || typeof file.path !== "string" || !isHtmlEntry(file.path)) throw new Error(desktopText("只能预览 HTML 文件", "Only HTML files can be previewed"));
    const id = randomUUID();
    const run: HtmlPreviewRun = {
      id,
      ownerId,
      targetId: input.targetId,
      workspaceId: input.workspaceId,
      source,
      entryPath: file.path,
      entryUrlPath: normalizeUrlPath(file.path),
      html: input.html,
      scriptsEnabled: input.scriptsEnabled,
    };
    this.runs.set(id, run);
    return { id, url: this.urlBase(run) };
  }

  release(id: string, ownerId: number | string): void {
    const run = this.runs.get(id);
    if (run && run.ownerId === ownerId) this.runs.delete(id);
  }

  releaseOwner(ownerId: number | string): void {
    for (const [id, run] of this.runs) if (run.ownerId === ownerId) this.runs.delete(id);
  }

  dispose(): void {
    this.runs.clear();
  }
  private async resource(run: HtmlPreviewRun, targetPath: string): Promise<HtmlPreviewResponse> {
    const mime = mimeFor(targetPath);
    if (!mime) return { status: 403, headers: {} };
    if (run.source === "system") return { status: 403, headers: {} };
    const query = this.query(run.targetId);
    const inspected = await query({ queryName: "workspace.file.inspect", input: { workspaceId: run.workspaceId as WorkspaceId, path: targetPath } });
    if (!inspected.ok) return { status: 404, headers: {} };
    const file = inspected.result as { path: string; version: string; size: number };
    if (typeof file.size !== "number" || file.size > MAX_RESOURCE_BYTES) return { status: 413, headers: {} };
    const chunks: Buffer[] = [];
    let offset = 0;
    while (offset < file.size) {
      const length = Math.min(CHUNK_BYTES, file.size - offset);
      const chunk = await query({ queryName: "workspace.file.readChunk", input: { workspaceId: run.workspaceId as WorkspaceId, path: targetPath, version: file.version, offset, length } });
      if (!chunk.ok) return { status: 404, headers: {} };
      const value = chunk.result as { data: string; bytes: number };
      if (!value.bytes) return { status: 502, headers: {} };
      chunks.push(Buffer.from(value.data, "base64"));
      offset += value.bytes;
    }
    return {
      status: 200,
      headers: {
        "Content-Type": mime,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Access-Control-Allow-Origin": "*",
      },
      body: Buffer.concat(chunks),
    };
  }

  async response(id: string, encodedPath: string, method: string, sourceBaseUrl: string): Promise<HtmlPreviewResponse> {
    if (method !== "GET" && method !== "HEAD") return { status: 405, headers: { Allow: "GET, HEAD" } };
    const run = this.runs.get(id);
    if (!run) return { status: 404, headers: {} };
    let relative: string;
    try {
      const parts = encodedPath.split("/").filter(Boolean).map(part => decodeURIComponent(part));
      if (parts.some(part => part === ".." || part === "." || part.includes("\0") || part.includes("/") || part.includes("\\"))) {
        return { status: 403, headers: {} };
      }
      relative = parts.join("/");
    } catch {
      return { status: 400, headers: {} };
    }
    if (!relative) return { status: 404, headers: {} };
    const targetPath = run.source === "system" ? systemTarget(run, relative) : relative;
    const isEntry = normalizeSlashes(targetPath) === normalizeSlashes(run.entryPath);
    const headers: Record<string, string> = {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Access-Control-Allow-Origin": "*",
    };
    if (isEntry) {
      const source = `${sourceBaseUrl.replace(/\/$/, "")}/`;
      const scripts = run.scriptsEnabled ? `script-src 'unsafe-inline' ${source}` : "script-src 'none'";
      headers["Content-Type"] = "text/html; charset=utf-8";
      headers["Content-Security-Policy"] = [
        "default-src 'none'",
        scripts,
        `style-src 'unsafe-inline' ${source}`,
        `img-src data: blob: ${source}`,
        `font-src data: ${source}`,
        `media-src blob: data: ${source}`,
        "connect-src 'none'",
        "object-src 'none'",
        "frame-src 'none'",
        "worker-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        "navigate-to 'none'",
      ].join("; ");
      const html = run.scriptsEnabled ? injectDiagnostics(run.html) : run.html;
      return { status: 200, headers, ...(method === "HEAD" ? {} : { body: Buffer.from(html, "utf8") }) };
    }
    const result = await this.resource(run, targetPath);
    if (result.status !== 200) return result;
    return { ...result, headers: { ...headers, ...result.headers }, ...(method === "HEAD" ? { body: undefined } : {}) };
  }
}
