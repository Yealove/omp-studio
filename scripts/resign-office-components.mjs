#!/usr/bin/env node
/**
 * Copy the upstream Office preview archives to the fork and re-sign their
 * manifests under the fork release key. The engine archives are huge and
 * unchanged, so only the manifest URL and signature are rewritten.
 */
import { createHash, sign } from "node:crypto";
import { createReadStream } from "node:fs";
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalUpdateJson, createTrustedKeyVerifier } from "@omp-studio/runtime-installer";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const OFFICE_PLATFORMS = ["win32-x64", "win32-arm64", "darwin-arm64"];
const SIGNING_PREFIX = "omp-studio-office-preview-v1\n";

function argument(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? fallback : process.argv[index + 1];
}

async function packageKeys(directory = join(root, "packaging", "keys")) {
  const table = JSON.parse(await readFile(join(directory, "trusted-keys.json"), "utf8"));
  const keys = {};
  for (const [id, name] of Object.entries(table.keys)) keys[id] = await readFile(join(directory, name));
  return keys;
}

function signingBytes(manifest) {
  return Buffer.from(SIGNING_PREFIX + canonicalUpdateJson(manifest));
}

/**
 * @param {{
 *   source: string; output: string; repo: string; tag: string;
 *   keys: Readonly<Record<string, string | Buffer>>;
 *   signingKey: string | Buffer; keyId: string;
 *   platforms?: readonly string[];
 * }} options
 */
export async function resignOfficeComponents(options) {
  const { source, output, repo, tag, keys, signingKey, keyId, platforms = OFFICE_PLATFORMS } = options;
  const names = new Set(await readdir(source));
  await rm(output, { recursive: true, force: true });
  await mkdir(output, { recursive: true });
  const verifier = createTrustedKeyVerifier(keys);
  const written = [];
  for (const platform of platforms) {
    const manifestName = `office-preview-${platform}.json`;
    if (!names.has(manifestName)) throw new Error(`Missing Office component manifest: ${manifestName}`);
    const envelope = JSON.parse(await readFile(join(source, manifestName), "utf8"));
    const manifest = envelope.manifest;
    if (manifest.platform !== platform || manifest.component !== "office-preview") throw new Error(`Office component identity mismatch: ${platform}`);
    if (!verifier.verify(envelope.signature, signingBytes(manifest))) throw new Error(`Office component signature invalid: ${platform}`);
    const archive = join(source, manifest.archive.url.split("/").at(-1));
    if (!names.has(archive.split("/").at(-1))) throw new Error(`Missing Office component archive: ${manifest.archive.url}`);
    if ((await stat(archive)).size !== manifest.archive.bytes) throw new Error(`Office component size mismatch: ${platform}`);
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(archive)) hash.update(chunk);
    if (hash.digest("hex") !== manifest.archive.sha256) throw new Error(`Office component digest mismatch: ${platform}`);
    const file = archive.split("/").at(-1);
    const next = { ...manifest, archive: { ...manifest.archive, url: `https://github.com/${repo}/releases/download/${tag}/${file}` } };
    const signature = { algorithm: "ed25519", keyId, payloadSha256: createHash("sha256").update(signingBytes(next)).digest("hex"), signature: sign(null, signingBytes(next), signingKey).toString("base64url") };
    if (!verifier.verify(signature, signingBytes(next))) throw new Error(`Office component re-signature invalid: ${platform}`);
    await cp(archive, join(output, file));
    await writeFile(join(output, manifestName), `${JSON.stringify({ manifest: next, signature }, null, 2)}\n`);
    written.push({ platform, file, manifestName });
  }
  return written;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const source = resolve(argument("source", "upstream-office"));
  const output = resolve(argument("output", "outputs/office-preview"));
  const repo = argument("repo", process.env.GITHUB_REPOSITORY ?? "Yealove/omp-studio");
  const tag = argument("tag", "office-preview");
  const keyId = argument("key-id", process.env.OMP_RUNTIME_SIGNING_KEY_ID ?? "omp-studio-fork-2026");
  const keyPath = argument("key-file", process.env.OMP_RUNTIME_SIGNING_KEY);
  if (!keyPath) throw new Error("Provide --key-file or OMP_RUNTIME_SIGNING_KEY");
  const keys = await packageKeys();
  if (!keys[keyId]) throw new Error(`Signing key ${keyId} is not trusted in packaging/keys/trusted-keys.json`);
  const written = await resignOfficeComponents({ source, output, repo, tag, keys, signingKey: await readFile(keyPath), keyId });
  for (const item of written) console.log(`Re-signed Office component: ${item.platform} (${item.file})`);
}
