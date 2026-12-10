import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArtifactLibrary } from "@omp-studio/studio-host";
import { artifactResponse, registerArtifactIpc } from "../src/chrome-artifacts.js";
import { CHROME_ARTIFACT_CHANNELS } from "../src/chrome-artifacts-shared.js";
import type { ChromeImageIpcMain } from "../src/chrome-image.js";

test("artifact export copies through the owning library and names the storage failure", async () => {
  const directory = await mkdtemp(join(tmpdir(), "studio-artifact-ipc-"));
  try {
    const library = new ArtifactLibrary({ profileDirectory: directory });
    const record = await library.registerBytes({ kind: "export", name: "session.zip", mimeType: "application/zip" }, Buffer.from("payload"));
    const handlers = new Map<string, (event: { sender: unknown }, input: unknown) => Promise<unknown>>();
    const ipcMain = {
      handle(channel: string, listener: (event: { sender: unknown }, input: unknown) => Promise<unknown>) { handlers.set(channel, listener); },
      removeHandler(channel: string) { handlers.delete(channel); },
    };
    let destination = join(directory, "saved.zip");
    registerArtifactIpc({
      ipcMain: ipcMain as unknown as ChromeImageIpcMain,
      isTrustedSender: () => true,
      library: () => library,
      chooseDirectory: async () => undefined,
      chooseFile: async () => undefined,
      chooseExport: async () => destination,
    });
    const handler = handlers.get(CHROME_ARTIFACT_CHANNELS.export)!;
    const event = { sender: { isDestroyed: () => false } };
    assert.deepEqual(await handler(event, { artifactId: record.artifactId }), { ok: true, cancelled: false });
    assert.equal(await readFile(destination, "utf8"), "payload");
    destination = directory;
    const directoryTarget = await handler(event, { artifactId: record.artifactId }) as { ok: boolean; message: string };
    assert.equal(directoryTarget.ok, false);
    assert.match(directoryTarget.message, /folder|文件夹/u);
    const missing = await handler(event, { artifactId: "00000000-0000-4000-8000-000000000000" }) as { ok: boolean; message: string };
    assert.equal(missing.ok, false);
    assert.match(missing.message, /artifact library|产物库/u);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("private artifact media streams handle ranges, HEAD, and invalid identities", async () => {
  const directory = await mkdtemp(join(tmpdir(), "studio-artifact-http-"));
  try {
    const library = new ArtifactLibrary({ profileDirectory: directory });
    const row = await library.registerBytes({ kind: "audio", name: "audio.wav", mimeType: "audio/wav" }, Buffer.from("0123456789"));
    const url = "omp-artifact://library/" + row.artifactId;
    const allowed = await artifactResponse(new Request(url, { headers: { Origin: "null" } }), library, "null");
    assert.equal(allowed.headers.get("access-control-allow-origin"), "null"); await allowed.body?.cancel();
    assert.equal((await artifactResponse(new Request(url, { headers: { Origin: "https://untrusted.example" } }), library, "null")).status, 403);
    const range = await artifactResponse(new Request(url, { headers: { Range: "bytes=2-5" } }), library);
    assert.equal(range.status, 206); assert.equal(range.headers.get("content-range"), "bytes 2-5/10");
    assert.equal(await range.text(), "2345");
    const suffix = await artifactResponse(new Request(url, { headers: { Range: "bytes=-3" } }), library);
    assert.equal(await suffix.text(), "789");
    const head = await artifactResponse(new Request(url, { method: "HEAD" }), library);
    assert.equal(head.headers.get("content-length"), "10"); assert.equal(await head.text(), "");
    assert.equal((await artifactResponse(new Request(url, { headers: { Range: "bytes=10-" } }), library)).status, 416);
    assert.equal((await artifactResponse(new Request(url + "?path=other"), library)).status, 400);
    assert.equal((await artifactResponse(new Request("omp-artifact://library/invalid"), library)).status, 404);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
