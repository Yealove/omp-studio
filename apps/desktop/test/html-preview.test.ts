import test from "node:test";
import assert from "node:assert/strict";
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

test("rejects invalid preview inputs and releases runs only for their owner", async () => {
  const preview = createPreview({ "index.html": "old" });
  await assert.rejects(() => preview.open({ targetId: null, workspaceId: "workspace", path: "notes.txt", html: "", scriptsEnabled: false }, 1));
  await assert.rejects(() => preview.open({ targetId: null, workspaceId: "workspace", path: "index.html", html: "x".repeat(8 * 1024 * 1024 + 1), scriptsEnabled: false }, 1));
  const handle = await preview.open({ targetId: null, workspaceId: "workspace", path: "index.html", html, scriptsEnabled: false }, 2);
  const id = new URL(handle.url).hostname;
  const base = `omp-html://${id}`;
  preview.release(id, 1);
  assert.equal((await preview.response(id, "index.html", "GET", base)).status, 200);
  preview.releaseOwner(2);
  assert.equal((await preview.response(id, "index.html", "GET", base)).status, 404);
});
