#!/usr/bin/env node
/**
 * Republish upstream remote environments with this fork's Host, Web workbench
 * and verification keys.
 *
 * The fork does not build signed Runtime artifacts, but the remote bundle is
 * mostly platform-independent JavaScript around the upstream private Node,
 * Runtime and node-pty binaries. Reusing those upstream bytes and replacing
 * only the fork-owned layers keeps remote workspaces on the same code as the
 * desktop app without a six-platform native build matrix.
 */
import { createHash, sign } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { copyRemoteHostBundle } from "./bundle-remote-host.mjs";
import { remoteEnvironmentSigningBytes, verifyRemoteEnvironment } from "@omp-studio/runtime-installer";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const { unzipSync, zipSync } = createRequire(import.meta.url)("fflate");

function argument(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? fallback : process.argv[index + 1];
}

async function digest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function packageKeys(directory = join(root, "packaging", "keys")) {
  const table = JSON.parse(await readFile(join(directory, "trusted-keys.json"), "utf8"));
  const keys = {};
  for (const [id, name] of Object.entries(table.keys)) keys[id] = await readFile(join(directory, name));
  return keys;
}

async function collectFiles(directory, prefix = "") {
  const files = {};
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name), name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(files, await collectFiles(path, name));
    else files[name] = await readFile(path);
  }
  return files;
}

async function unpack(archive, platform, directory) {
  await mkdir(directory, { recursive: true });
  if (platform.startsWith("win32-")) {
    const files = unzipSync(await readFile(archive));
    for (const [name, bytes] of Object.entries(files)) {
      if (name.endsWith("/")) continue;
      const path = join(directory, ...name.split("/"));
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes);
    }
  } else {
    execFileSync("tar", ["-xzf", archive, "-C", directory], { stdio: "inherit" });
  }
}

async function pack(payload, platform, archive) {
  await rm(archive, { force: true });
  if (platform.startsWith("win32-")) {
    await writeFile(archive, zipSync(await collectFiles(payload), { level: 1 }));
  } else {
    execFileSync("tar", ["-czf", archive, "-C", payload, "."], { stdio: "inherit" });
  }
}

/** Copy the fork's Host and Web workbench into an extracted upstream payload. */
async function replaceForkLayers(payload, layers) {
  const nodeModules = join(payload, "web", "node_modules"), preserved = join(payload, ".node-modules");
  await rm(preserved, { recursive: true, force: true });
  await rename(nodeModules, preserved).catch(error => { if (error.code !== "ENOENT") throw error; });
  for (const name of ["host.mjs", "host.json"]) await rm(join(payload, name), { force: true });
  for (const name of await readdir(payload)) if (/^archive-worker-[a-f0-9]{64}\.mjs$/u.test(name)) await rm(join(payload, name), { force: true });
  await copyRemoteHostBundle(layers.remoteHost, payload);
  await rm(join(payload, "web"), { recursive: true, force: true });
  await cp(layers.webHost, join(payload, "web"), { recursive: true });
  await cp(layers.renderer, join(payload, "web", "renderer"), { recursive: true });
  await mkdir(join(payload, "web", "node_modules"), { recursive: true });
  await cp(preserved, join(payload, "web", "node_modules"), { recursive: true }).catch(error => { if (error.code !== "ENOENT") throw error; });
  await rm(preserved, { recursive: true, force: true });
  await rm(join(payload, "keys"), { recursive: true, force: true });
  await mkdir(join(payload, "keys"), { recursive: true });
  const table = JSON.parse(await readFile(join(layers.keys, "trusted-keys.json"), "utf8"));
  await cp(join(layers.keys, "trusted-keys.json"), join(payload, "keys", "trusted-keys.json"));
  for (const name of new Set(Object.values(table.keys))) await cp(join(layers.keys, name), join(payload, "keys", name));
}

/**
 * @param {{
 *   source: string; output: string; repo: string; sourceRepo: string;
 *   appVersion: string; keys: Readonly<Record<string, string | Buffer>>;
 *   signingKey: string | Buffer; keyId: string;
 *   layers: { remoteHost: string; webHost: string; renderer: string; keys: string };
 *   platforms?: readonly string[]; protocolVersion?: number;
 * }} options
 */
export async function rebuildRemoteEnvironments(options) {
  const {
    source, output, repo, sourceRepo, appVersion, keys, signingKey, keyId, layers,
    platforms = ["win32-x64", "win32-arm64", "darwin-x64", "darwin-arm64", "linux-x64", "linux-arm64"],
    protocolVersion,
  } = options;
  const names = new Set(await readdir(source));
  await rm(output, { recursive: true, force: true });
  await mkdir(output, { recursive: true });
  const written = [];
  for (const platform of platforms) {
    const manifestName = `remote-environment-${platform}.json`;
    if (!names.has(manifestName)) throw new Error(`Missing upstream remote environment manifest: ${manifestName}`);
    const value = JSON.parse(await readFile(join(source, manifestName), "utf8"));
    verifyRemoteEnvironment(value, keys, sourceRepo, platform, value.manifest.appVersion);
    if (protocolVersion !== undefined && value.manifest.protocolVersion !== protocolVersion) throw new Error(`Upstream remote environment protocol ${value.manifest.protocolVersion} does not match this client (${protocolVersion}): ${platform}`);
    const sourceArchive = join(source, value.manifest.archive.asset);
    if (!names.has(value.manifest.archive.asset)) throw new Error(`Missing upstream remote environment archive: ${value.manifest.archive.asset}`);
    if ((await stat(sourceArchive)).size !== value.manifest.archive.size) throw new Error(`Upstream remote environment size mismatch: ${platform}`);
    if (await digest(sourceArchive) !== value.manifest.archive.sha256) throw new Error(`Upstream remote environment digest mismatch: ${platform}`);
    const stage = await mkdtemp(join(tmpdir(), "omp-remote-rebuild-"));
    try {
      const payload = join(stage, "payload");
      await unpack(sourceArchive, platform, payload);
      const nodeName = platform.startsWith("win32-") ? "node.exe" : "bin/node";
      const nodeSha = await digest(join(payload, "node", nodeName)).catch(() => "");
      if (nodeSha !== value.manifest.nodeSha256) throw new Error(`Upstream remote environment Node mismatch: ${platform}`);
      await replaceForkLayers(payload, layers);
      const hostSha = await digest(join(payload, "host.mjs"));
      const archive = join(stage, `omp-studio-remote-${appVersion}-${platform}.${platform.startsWith("win32-") ? "zip" : "tar.gz"}`);
      await pack(payload, platform, archive);
      const asset = basename(archive);
      const manifest = {
        ...value.manifest,
        repo,
        appVersion,
        hostSha256: hostSha,
        archive: { ...value.manifest.archive, asset, url: `https://github.com/${repo}/releases/download/v${appVersion}/${asset}`, size: (await stat(archive)).size, sha256: await digest(archive) },
      };
      const envelope = { manifest, signature: { algorithm: "ed25519", keyId, value: sign(null, remoteEnvironmentSigningBytes(manifest), signingKey).toString("base64url") } };
      await cp(archive, join(output, asset));
      await writeFile(join(output, manifestName), `${JSON.stringify(envelope, null, 2)}\n`);
      verifyRemoteEnvironment(envelope, keys, repo, platform, appVersion);
      written.push({ platform, asset, manifestName });
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }
  return written;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const source = resolve(argument("source", "upstream-remote"));
  const output = resolve(argument("output", "outputs/remote-environments"));
  const repo = argument("repo", process.env.GITHUB_REPOSITORY ?? "Yealove/omp-studio");
  const sourceRepo = argument("source-repo", process.env.OMP_UPSTREAM_REPO ?? "the-snowpear/omp-studio");
  const appVersion = argument("app-version", JSON.parse(await readFile(join(root, "package.json"), "utf8")).version);
  const keyId = argument("key-id", process.env.OMP_RUNTIME_SIGNING_KEY_ID ?? "omp-studio-fork-2026");
  const keyPath = argument("key-file", process.env.OMP_RUNTIME_SIGNING_KEY);
  const protocolVersion = argument("protocol-version") === undefined ? undefined : Number(argument("protocol-version"));
  if (!keyPath) throw new Error("Provide --key-file or OMP_RUNTIME_SIGNING_KEY");
  const keys = await packageKeys();
  if (!keys[keyId]) throw new Error(`Signing key ${keyId} is not trusted in packaging/keys/trusted-keys.json`);
  const written = await rebuildRemoteEnvironments({
    source, output, repo, sourceRepo, appVersion, keys, protocolVersion,
    layers: {
      remoteHost: resolve(argument("remote-host", "apps/desktop/dist/remote-host")),
      webHost: resolve(argument("web-host", "apps/desktop/dist/web-host")),
      renderer: resolve(argument("renderer", "apps/renderer/dist")),
      keys: resolve(argument("keys", "packaging/keys")),
    },
    signingKey: await readFile(keyPath), keyId,
  });
  for (const item of written) console.log(`Rebuilt remote environment: ${item.platform} (${item.asset})`);
}
