import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createRequire } from "node:module";
import { remoteEnvironmentSigningBytes, verifyRemoteEnvironment } from "@omp-studio/runtime-installer";
import { rebuildRemoteEnvironments } from "./rebuild-remote-environments.mjs";

const { unzipSync, zipSync } = createRequire(import.meta.url)("fflate");
const sourceRepo = "upstream/omp-studio";
const repo = "fork/omp-studio";
const forkKeyId = "fork-test";
const upstreamKeyId = "upstream-test";
const forkKeys = generateKeyPairSync("ed25519");
const upstreamKeys = generateKeyPairSync("ed25519");
const keys = {
  [forkKeyId]: forkKeys.publicKey.export({ type: "spki", format: "pem" }),
  [upstreamKeyId]: upstreamKeys.publicKey.export({ type: "spki", format: "pem" }),
};
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

async function writeTar(root, files) {
  const payload = join(root, "payload");
  for (const [name, bytes] of Object.entries(files)) {
    const path = join(payload, ...name.split("/"));
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, bytes);
  }
  const archive = join(root, "upstream.tar.gz");
  execFileSync("tar", ["-czf", archive, "-C", payload, "."]);
  return archive;
}

async function fixture(platform, files, archivePath) {
  const root = await mkdtemp(join(tmpdir(), "omp-remote-rebuild-"));
  const source = join(root, "source"), output = join(root, "output");
  await mkdir(source, { recursive: true });
  const asset = `omp-studio-remote-0.2.14-${platform}.${platform.startsWith("win32-") ? "zip" : "tar.gz"}`;
  await writeFile(join(source, asset), await readFile(archivePath));
  const archive = await readFile(join(source, asset));
  const manifest = {
    schema: 1, repo: sourceRepo, platform, appVersion: "0.2.14",
    runtimeVersion: "19.2.1-studio.17", nodeVersion: "24.17.0", protocolVersion: 3,
    hostSha256: hash(files["host.mjs"]), nodeSha256: hash(files[platform.startsWith("win32-") ? "node/node.exe" : "node/bin/node"]),
    archive: { asset, url: `https://github.com/${sourceRepo}/releases/download/v0.2.14/${asset}`, size: archive.length, sha256: hash(archive) },
  };
  const envelope = { manifest, signature: { algorithm: "ed25519", keyId: upstreamKeyId, value: sign(null, remoteEnvironmentSigningBytes(manifest), upstreamKeys.privateKey).toString("base64url") } };
  await writeFile(join(source, `remote-environment-${platform}.json`), JSON.stringify(envelope));
  const layers = {
    remoteHost: join(root, "remote-host"), webHost: join(root, "web-host"),
    renderer: join(root, "renderer"), keys: join(root, "keys"),
  };
  await mkdir(layers.remoteHost, { recursive: true });
  await mkdir(layers.webHost, { recursive: true });
  await mkdir(layers.renderer, { recursive: true });
  await mkdir(layers.keys, { recursive: true });
  const forkWorker = Buffer.from("fork-worker");
  const forkWorkerName = `archive-worker-${hash(forkWorker)}.mjs`;
  const forkHost = Buffer.from(`import "./${forkWorkerName}";`);
  await writeFile(join(layers.remoteHost, "host.mjs"), forkHost);
  await writeFile(join(layers.remoteHost, forkWorkerName), forkWorker);
  await writeFile(join(layers.remoteHost, "host.json"), JSON.stringify({
    version: 1, sha256: hash(forkHost), bytes: forkHost.length,
    files: [{ name: forkWorkerName, sha256: hash(forkWorker), bytes: forkWorker.length }],
  }));
  await writeFile(join(layers.webHost, "host.mjs"), "fork-web-host");
  await writeFile(join(layers.renderer, "web.html"), "<html>fork</html>");
  await writeFile(join(layers.keys, "trusted-keys.json"), JSON.stringify({ schema: 1, activeKeyId: forkKeyId, keys: { [forkKeyId]: "fork.pem" } }));
  await writeFile(join(layers.keys, "fork.pem"), keys[forkKeyId]);
  return { root, source, output, layers, forkHost, forkWorker, forkWorkerName, keys };
}

async function extractTar(archive, directory) {
  await mkdir(directory, { recursive: true });
  execFileSync("tar", ["-xzf", archive, "-C", directory]);
}

async function extractZip(archive, directory) {
  const entries = unzipSync(await readFile(archive));
  for (const [name, bytes] of Object.entries(entries)) {
    if (name.endsWith("/")) continue;
    const path = join(directory, ...name.split("/"));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }
}

test("rebuilds a Linux remote environment around the fork host and keys", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-remote-source-"));
  const node = Buffer.from("upstream-node");
  const files = {
    "node/bin/node": node,
    "web/node_modules/node-pty/package.json": "{}",
    "web/host.mjs": "upstream-web-host",
    "host.mjs": "upstream-host",
    "keys/trusted-keys.json": JSON.stringify({ schema: 1, activeKeyId: upstreamKeyId, keys: { [upstreamKeyId]: "upstream.pem" } }),
    "keys/upstream.pem": keys[upstreamKeyId],
  };
  const archive = await writeTar(root, files);
  const f = await fixture("linux-x64", files, archive);
  const [written] = await rebuildRemoteEnvironments({
    source: f.source, output: f.output, repo, sourceRepo, appVersion: "0.2.15",
    keys, signingKey: forkKeys.privateKey.export({ type: "pkcs8", format: "pem" }),
    keyId: forkKeyId, layers: f.layers, protocolVersion: 3, platforms: ["linux-x64"],
  });
  assert.equal(written.asset, "omp-studio-remote-0.2.15-linux-x64.tar.gz");
  const envelope = JSON.parse(await readFile(join(f.output, "remote-environment-linux-x64.json"), "utf8"));
  verifyRemoteEnvironment(envelope, keys, repo, "linux-x64", "0.2.15");
  assert.equal(envelope.manifest.hostSha256, hash(f.forkHost));
  assert.equal(envelope.manifest.nodeSha256, hash(node));
  const extracted = join(f.root, "extracted");
  await extractTar(join(f.output, written.asset), extracted);
  assert.deepEqual(await readFile(join(extracted, "host.mjs")), f.forkHost);
  assert.deepEqual(await readFile(join(extracted, f.forkWorkerName)), f.forkWorker);
  assert.deepEqual(await readFile(join(extracted, "node/bin/node")), node);
  assert.equal(await readFile(join(extracted, "web/renderer/web.html"), "utf8"), "<html>fork</html>");
  assert.equal(await readFile(join(extracted, "web/host.mjs"), "utf8"), "fork-web-host");
  assert.equal(await readFile(join(extracted, "web/node_modules/node-pty/package.json"), "utf8"), "{}");
  const table = JSON.parse(await readFile(join(extracted, "keys/trusted-keys.json"), "utf8"));
  assert.equal(table.activeKeyId, forkKeyId);
  assert.ok(table.keys[forkKeyId]);
});

test("rebuilds a Windows remote environment as a zip", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-remote-source-"));
  const node = Buffer.from("upstream-node");
  const files = {
    "node/node.exe": node,
    "web/node_modules/node-pty/package.json": "{}",
    "web/host.mjs": "upstream-web-host",
    "host.mjs": "upstream-host",
  };
  const archive = join(root, "upstream.zip");
  await writeFile(archive, zipSync(Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, Buffer.from(bytes)]))));
  const f = await fixture("win32-x64", files, archive);
  const [written] = await rebuildRemoteEnvironments({
    source: f.source, output: f.output, repo, sourceRepo, appVersion: "0.2.15",
    keys, signingKey: forkKeys.privateKey.export({ type: "pkcs8", format: "pem" }),
    keyId: forkKeyId, layers: f.layers, protocolVersion: 3, platforms: ["win32-x64"],
  });
  assert.equal(written.asset, "omp-studio-remote-0.2.15-win32-x64.zip");
  const envelope = JSON.parse(await readFile(join(f.output, "remote-environment-win32-x64.json"), "utf8"));
  verifyRemoteEnvironment(envelope, keys, repo, "win32-x64", "0.2.15");
  const extracted = join(f.root, "extracted");
  await extractZip(join(f.output, written.asset), extracted);
  assert.deepEqual(await readFile(join(extracted, "host.mjs")), f.forkHost);
  assert.deepEqual(await readFile(join(extracted, f.forkWorkerName)), f.forkWorker);
  assert.deepEqual(await readFile(join(extracted, "node/node.exe")), node);
  assert.equal(await readFile(join(extracted, "web/renderer/web.html"), "utf8"), "<html>fork</html>");
});
