import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { canonicalUpdateJson, createTrustedKeyVerifier } from "@omp-studio/runtime-installer";
import { resignOfficeComponents } from "./resign-office-components.mjs";

const keyId = "office-test";
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const keys = { [keyId]: publicKey.export({ type: "spki", format: "pem" }) };
const repo = "fork/omp-studio";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const payload = manifest => Buffer.from(`omp-studio-office-preview-v1\n${canonicalUpdateJson(manifest)}`);

async function fixture(platform = "win32-x64") {
  const root = await mkdtemp(join(tmpdir(), "omp-office-resign-")), source = join(root, "source"), output = join(root, "output");
  await mkdir(source);
  const archive = Buffer.from("office-engine-fixture"), file = `office-preview-${platform}-26.8.2.zip`;
  await writeFile(join(source, file), archive);
  const manifest = {
    schema: 1, component: "office-preview", version: "26.8.2", platform,
    engineVersion: "26.8.2", entrypoint: platform.startsWith("win32-") ? "LibreOffice/program/soffice.com" : "LibreOffice.app/Contents/MacOS/soffice",
    archive: { url: `https://github.com/upstream/omp-studio/releases/download/office-preview/${file}`, sha256: hash(archive), bytes: archive.length },
    sourceUrl: "https://www.libreoffice.org/download/download-libreoffice/", license: "MPL-2.0",
  };
  await writeFile(join(source, `office-preview-${platform}.json`), JSON.stringify({
    manifest,
    signature: { algorithm: "ed25519", keyId, payloadSha256: hash(payload(manifest)), signature: sign(null, payload(manifest), privateKey).toString("base64url") },
  }));
  return { source, output, archive, file };
}

test("re-signs the Office manifest for the fork release without changing the archive", async () => {
  const f = await fixture();
  const [written] = await resignOfficeComponents({
    source: f.source, output: f.output, repo, tag: "office-preview", keys,
    signingKey: privateKey.export({ type: "pkcs8", format: "pem" }), keyId, platforms: ["win32-x64"],
  });
  assert.equal(written.file, f.file);
  assert.deepEqual(await readFile(join(f.output, f.file)), f.archive);
  const envelope = JSON.parse(await readFile(join(f.output, "office-preview-win32-x64.json"), "utf8"));
  assert.ok(createTrustedKeyVerifier(keys).verify(envelope.signature, payload(envelope.manifest)));
  assert.equal(envelope.manifest.archive.url, `https://github.com/${repo}/releases/download/office-preview/${f.file}`);
});

test("rejects an Office archive whose bytes do not match its manifest", async () => {
  const f = await fixture();
  await writeFile(join(f.source, f.file), Buffer.alloc(f.archive.length, 0x78));
  await assert.rejects(() => resignOfficeComponents({
    source: f.source, output: f.output, repo, tag: "office-preview", keys,
    signingKey: privateKey.export({ type: "pkcs8", format: "pem" }), keyId, platforms: ["win32-x64"],
  }), /digest mismatch/);
});
