import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import type { ClientTransport } from "@omp-studio/client-contract";
import { encodePreviewUrlPath, HtmlPreviewResources } from "../src/html-preview.js";

function workspaceTransport(files: Record<string, string>) {
  const query = async (request: { queryName: string; input: Record<string, unknown> }) => {
    const path = String(request.input.path ?? "");
    if (request.queryName === "workspace.file.inspect" || request.queryName === "fs.file.inspect") {
      const body = files[path] ?? files[`/${path}`];
      if (body === undefined) return { ok: false as const, error: { message: "missing" } };
      return {
        ok: true as const,
        result: {
          path: request.queryName === "fs.file.inspect" && !path.startsWith("/") ? `/${path}` : path,
          id: path,
          name: path.split("/").pop() ?? path,
          mime: "text/plain",
          size: Buffer.byteLength(body),
          version: "v1",
          writable: true,
        },
      };
    }
    if (request.queryName === "workspace.file.readChunk") {
      const body = files[path] ?? files[`/${path}`];
      if (body === undefined) return { ok: false as const, error: { message: "missing" } };
      const offset = Number(request.input.offset ?? 0);
      const length = Number(request.input.length ?? 0);
      return {
        ok: true as const,
        result: {
          data: Buffer.from(body).subarray(offset, offset + length).toString("base64"),
          bytes: Math.min(length, Math.max(0, Buffer.byteLength(body) - offset)),
        },
      };
    }
    return { ok: false as const, error: { message: `unsupported: ${request.queryName}` } };
  };
  return { query } as unknown as Pick<ClientTransport, "query">;
}

function createPreview(files: Record<string, string>) {
  const transport = workspaceTransport(files);
  return new HtmlPreviewResources(() => transport, run => `omp-html://${run.id}/${encodePreviewUrlPath(run.entryUrlPath)}`);
}

const html = "<!doctype html><html><head><link rel=\"stylesheet\" href=\"./styles.css\"></head><body>Hello <script>console.log('ok')</script></body></html>";

interface PreviewStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  clear(): void;
  key(index: number): string | null;
  length: number;
  [key: string]: unknown;
}

function isPreviewStorage(value: unknown): value is PreviewStorage {
  if (!value || typeof value !== "object") return false;
  return "getItem" in value && typeof value.getItem === "function"
    && "setItem" in value && typeof value.setItem === "function"
    && "removeItem" in value && typeof value.removeItem === "function"
    && "clear" in value && typeof value.clear === "function"
    && "key" in value && typeof value.key === "function"
    && "length" in value && typeof value.length === "number";
}

test("serves the draft HTML entry with a sandboxed CSP and relative workspace assets", async () => {
  const preview = createPreview({
    "pages/index.html": "old",
    "pages/styles.css": "body { color: red; }",
    "pages/logo.svg": "<svg></svg>",
  });
  const handle = await preview.open({ targetId: null, workspaceId: "workspace", path: "pages/index.html", html, scriptsEnabled: true }, 7);
  const id = new URL(handle.url).hostname;
  const base = `omp-html://${id}`;
  const entry = await preview.response(id, "pages/index.html", "GET", base);
  assert.equal(entry.status, 200);
  assert.equal(entry.headers["Content-Type"], "text/html; charset=utf-8");
  assert.match(entry.headers["Content-Security-Policy"] ?? "", /script-src 'unsafe-inline' omp-html:\/\/[^;]+/);
  assert.match(entry.headers["Content-Security-Policy"] ?? "", /connect-src 'none'/);
  assert.match(entry.body?.toString("utf8") ?? "", /data-omp-html-preview/);
  assert.match(entry.body?.toString("utf8") ?? "", /Hello/);

  const css = await preview.response(id, "pages/styles.css", "GET", base);
  assert.equal(css.status, 200);
  assert.equal(css.headers["Content-Type"], "text/css; charset=utf-8");
  assert.equal(css.body?.toString("utf8"), "body { color: red; }");

  const svg = await preview.response(id, "pages/logo.svg", "GET", base);
  assert.equal(svg.status, 200);
  assert.equal(svg.headers["Content-Type"], "image/svg+xml");

  preview.release(id, 7);
  assert.equal((await preview.response(id, "pages/index.html", "GET", base)).status, 404);
});

test("static mode rejects scripts by policy and traversal or non-web extensions", async () => {
  const preview = createPreview({ "pages/index.html": "old", ".env": "SECRET=1", "pages/secret.txt": "secret" });
  const handle = await preview.open({ targetId: null, workspaceId: "workspace", path: "pages/index.html", html, scriptsEnabled: false }, 1);
  const id = new URL(handle.url).hostname;
  const base = `omp-html://${id}`;
  const entry = await preview.response(id, "pages/index.html", "GET", base);
  assert.match(entry.headers["Content-Security-Policy"] ?? "", /script-src 'none'/);
  assert.doesNotMatch(entry.body?.toString("utf8") ?? "", /data-omp-html-preview/);
  assert.equal((await preview.response(id, "pages/../../.env", "GET", base)).status, 403);
  assert.equal((await preview.response(id, "pages/%2e%2e/.env", "GET", base)).status, 403);
  assert.equal((await preview.response(id, ".env", "GET", base)).status, 403);
  assert.equal((await preview.response(id, "pages/secret.txt", "GET", base)).status, 403);
  assert.equal((await preview.response(id, "pages/index.html", "POST", base)).status, 405);
});

test("system-file previews serve the draft entry but do not grant adjacent file access", async () => {
  const preview = createPreview({ "/tmp/demo/index.html": "old", "/tmp/demo/app.js": "alert(1)" });
  const handle = await preview.open({ targetId: null, workspaceId: "", path: "/tmp/demo/index.html", source: "system", html, scriptsEnabled: false }, 1);
  const id = new URL(handle.url).hostname;
  const base = `omp-html://${id}`;
  assert.equal(handle.url, `omp-html://${id}/tmp/demo/index.html`);
  assert.equal((await preview.response(id, "tmp/demo/index.html", "GET", base)).status, 200);
  assert.equal((await preview.response(id, "tmp/demo/app.js", "GET", base)).status, 403);
});

test("serves an in-memory snippet without touching workspace files and blocks relative resources", async () => {
  const preview = new HtmlPreviewResources(() => ({ query: async () => { throw new Error("unexpected query"); } }) as unknown as Pick<ClientTransport, "query">,
    run => `omp-html://${run.id}/${encodePreviewUrlPath(run.entryUrlPath)}`);
  const handle = await preview.open({ kind: "content", html, scriptsEnabled: true }, 3);
  const id = new URL(handle.url).hostname;
  const base = `omp-html://${id}`;
  assert.equal(handle.url, `omp-html://${id}/snippet.html`);
  const entry = await preview.response(id, "snippet.html", "GET", base);
  assert.equal(entry.status, 200);
  assert.match(entry.headers["Content-Security-Policy"] ?? "", /script-src 'unsafe-inline'/);
  assert.match(entry.headers["Content-Security-Policy"] ?? "", /connect-src 'none'/);
  assert.match(entry.headers["Content-Security-Policy"] ?? "", /frame-src 'none'/);
  assert.match(entry.body?.toString("utf8") ?? "", /data-omp-html-preview/);
  assert.equal((await preview.response(id, "styles.css", "GET", base)).status, 403);
  assert.equal((await preview.response(id, "snippet.html", "GET", base)).status, 200);
});

test("previews in the opaque sandbox get in-memory storage instead of SecurityError", async () => {
  const preview = new HtmlPreviewResources(() => ({ query: async () => { throw new Error("unexpected query"); } }) as unknown as Pick<ClientTransport, "query">,
    run => `omp-html://${run.id}/${encodePreviewUrlPath(run.entryUrlPath)}`);
  const handle = await preview.open({ kind: "content", html: "<!doctype html><html><body><script>localStorage.getItem('saved')</script></body></html>", scriptsEnabled: true }, 2);
  const id = new URL(handle.url).hostname;
  const entry = await preview.response(id, "snippet.html", "GET", `omp-html://${id}`);
  const body = entry.body?.toString("utf8") ?? "";
  assert.match(entry.headers["Content-Security-Policy"] ?? "", /connect-src 'none'/);
  const script = /<script data-omp-html-preview>([\s\S]*?)<\/script>/.exec(body)?.[1];
  assert.ok(script);
  const posted: unknown[] = [];
  const hostWindow: { addEventListener(): void; localStorage?: unknown; sessionStorage?: unknown } = { addEventListener() {} };
  const hostDocument: { cookie?: string } = {};
  runInNewContext(script, { window: hostWindow, document: hostDocument, parent: { postMessage: (message: unknown) => posted.push(message) } });
  assert.ok(isPreviewStorage(hostWindow.localStorage));
  const storage = hostWindow.localStorage;
  assert.equal(storage.getItem("saved"), null);
  storage.setItem("saved", "yes");
  assert.equal(storage.getItem("saved"), "yes");
  assert.equal(storage.length, 1);
  assert.equal(storage.key(0), "saved");
  storage.expando = 7;
  assert.equal(storage.getItem("expando"), "7");
  assert.deepEqual(Object.keys(storage).sort(), ["expando", "saved"]);
  storage.removeItem("saved");
  assert.equal(storage.getItem("saved"), null);
  storage.clear();
  assert.equal(storage.length, 0);
  assert.ok(isPreviewStorage(hostWindow.sessionStorage));
  hostWindow.sessionStorage.setItem("tab", "1");
  assert.equal(hostWindow.sessionStorage.getItem("tab"), "1");
  assert.equal(hostDocument.cookie, "");
  hostDocument.cookie = "theme=dark";
  assert.equal(hostDocument.cookie, "theme=dark");
  assert.equal(posted.length, 1);
  assert.ok(posted[0] && typeof posted[0] === "object" && "kind" in posted[0] && posted[0].kind === "omp-html-ready");
});

test("snippet previews stay static without permission and enforce the 1 MiB cap", async () => {
  const preview = new HtmlPreviewResources(() => ({ query: async () => { throw new Error("unexpected query"); } }) as unknown as Pick<ClientTransport, "query">,
    run => `omp-html://${run.id}/${encodePreviewUrlPath(run.entryUrlPath)}`);
  await assert.rejects(() => preview.open({ kind: "content", html: "x".repeat(1024 * 1024 + 1), scriptsEnabled: false }, 1), /1 MiB/);
  const handle = await preview.open({ kind: "content", html, scriptsEnabled: false }, 1);
  const id = new URL(handle.url).hostname;
  const entry = await preview.response(id, "snippet.html", "GET", `omp-html://${id}`);
  assert.match(entry.headers["Content-Security-Policy"] ?? "", /script-src 'none'/);
  assert.doesNotMatch(entry.body?.toString("utf8") ?? "", /data-omp-html-preview/);
});

test("rejects invalid preview inputs and releases runs only for their owner", async () => {
  const preview = createPreview({ "index.html": "old" });
  await assert.rejects(() => preview.open({ targetId: null, workspaceId: "workspace", path: "notes.txt", html: "", scriptsEnabled: false }, 1));
  await assert.rejects(() => preview.open({ targetId: null, workspaceId: "workspace", path: "index.html", html: "x".repeat(8 * 1024 * 1024 + 1), scriptsEnabled: false }, 1));
  await assert.rejects(() => preview.open({ kind: "content", html: 1 as unknown as string, scriptsEnabled: false }, 1));
  const handle = await preview.open({ targetId: null, workspaceId: "workspace", path: "index.html", html, scriptsEnabled: false }, 2);
  const id = new URL(handle.url).hostname;
  const base = `omp-html://${id}`;
  preview.release(id, 1);
  assert.equal((await preview.response(id, "index.html", "GET", base)).status, 200);
  preview.releaseOwner(2);
  assert.equal((await preview.response(id, "index.html", "GET", base)).status, 404);
});
