import { createHash } from "node:crypto";
import { appendFile, chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFile } from "../platform/shell-process.js";
import { promisify } from "node:util";
import { secureRemoteDirectory, sshArguments, systemSshExecutable, type SshConnection } from "./platform.js";
import { RemoteConnectionError } from "./errors.js";
import { desktopText } from "../desktop-language-shared.js";

export interface SshHostKey {
  readonly host: string;
  readonly type: string;
  readonly fingerprint: string;
  /** Normalized `host type base64` known_hosts line, safe to append verbatim. */
  readonly line: string;
}

export interface SshHostKeyOptions {
  readonly sshExecutable?: string | undefined;
  /** Resolved `ssh -G` config; used by isolated tests to avoid spawning system SSH. */
  readonly config?: Map<string, string> | undefined;
}

const MAX_HOST_KEYS = 8;
const INSPECT_TIMEOUT_MS = 20_000;
const KEY_TYPES: Record<string, true> = {
  "ssh-ed25519": true, "ssh-rsa": true, "rsa-sha2-256": true, "rsa-sha2-512": true,
  "ecdsa-sha2-nistp256": true, "ecdsa-sha2-nistp384": true, "ecdsa-sha2-nistp521": true,
  "sk-ssh-ed25519@openssh.com": true, "sk-ecdsa-sha2-nistp256@openssh.com": true,
};

async function sshConfig(connection: SshConnection, signal: AbortSignal, options: SshHostKeyOptions): Promise<Map<string, string>> {
  if (options.config) return options.config;
  const { stdout } = await promisify(execFile)(options.sshExecutable ?? systemSshExecutable(), ["-G", ...sshArguments(connection)], {
    encoding: "utf8", timeout: 15_000, maxBuffer: 1024 * 1024, windowsHide: true, signal,
  });
  return new Map(stdout.split(/\r?\n/u).map(line => {
    const at = line.indexOf(" ");
    return [line.slice(0, at), line.slice(at + 1)] as const;
  }));
}

function knownHostsPath(config: Map<string, string>): string {
  const path = (config.get("userknownhostsfile") ?? "").trim().split(/\s+/u)[0];
  if (!path || /[\r\n\0]/u.test(path)) throw new Error("System SSH did not resolve a user known_hosts file");
  return path;
}

/** OpenSSH uses the first `-o` value; replace the strict override before capturing. */
export function inspectionArguments(connection: SshConnection, knownHosts: string, globalHosts: string): string[] {
  const overrides = [
    "-o", "PreferredAuthentications=none",
    "-o", "StrictHostKeyChecking=accept-new",
    "-o", `UserKnownHostsFile=${knownHosts}`,
    "-o", `GlobalKnownHostsFile=${globalHosts}`,
    "-o", "UpdateHostKeys=no",
    "-o", "NumberOfPasswordPrompts=0",
  ];
  const base = sshArguments(connection);
  const rest: string[] = [];
  for (let index = 0; index < base.length; index++) {
    const value = base[index];
    if (value === undefined) continue;
    if (value === "-o" && /^StrictHostKeyChecking=/iu.test(base[index + 1] ?? "")) { index++; continue; }
    rest.push(value);
  }
  return [...overrides, ...rest, "true"];
}

export function parseHostKeys(text: string): SshHostKey[] {
  const keys: SshHostKey[] = [];
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("@")) continue;
    const parts = line.split(/\s+/u);
    if (parts.length < 3) continue;
    const host = parts[0], type = parts[1], base64 = parts[2];
    if (!host || !type || !base64 || !KEY_TYPES[type] || !/^[A-Za-z0-9+/=]+$/u.test(base64)) continue;
    let digest: Buffer;
    try { digest = createHash("sha256").update(Buffer.from(base64, "base64")).digest(); }
    catch { continue; }
    keys.push({ host, type, fingerprint: `SHA256:${digest.toString("base64").replace(/=+$/u, "")}`, line: `${host} ${type} ${base64}` });
    if (keys.length >= MAX_HOST_KEYS) break;
  }
  return keys;
}

function normalizeLines(text: string): string[] {
  const lines: string[] = [];
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("@")) continue;
    const parts = line.split(/\s+/u);
    const host = parts[0], type = parts[1], base64 = parts[2];
    if (host && type && base64) lines.push(`${host} ${type} ${base64}`);
  }
  return lines;
}

function hasConflict(current: string, keys: readonly SshHostKey[]): boolean {
  const incoming = new Set(keys.map(key => key.line));
  const hosts = new Set(keys.map(key => key.host));
  return normalizeLines(current).some(line => {
    const host = line.split(" ", 1)[0] ?? "";
    return hosts.has(host) && !incoming.has(line);
  });
}

/**
 * Captures the exact host key(s) OpenSSH would verify, in an isolated temporary
 * `known_hosts`. `accept-new` only writes into that temporary file; the user's
 * `known_hosts` is untouched until `trustSshHostKeys` runs after explicit confirmation.
 * `PreferredAuthentications=none` and `BatchMode=yes` stop the inspection connection
 * right after the key is recorded, without offering any credentials.
 */
export async function inspectSshHostKeys(connection: SshConnection, signal: AbortSignal, options: SshHostKeyOptions = {}): Promise<SshHostKey[]> {
  try {
    const config = await sshConfig(connection, signal, options);
    knownHostsPath(config);
    const directory = await mkdtemp(join(tmpdir(), "omp-ssh-hostkey-"));
    try {
      await secureRemoteDirectory(directory);
      const knownHosts = join(directory, "known_hosts");
      const globalHosts = join(directory, "global_known_hosts");
      await writeFile(globalHosts, "", { mode: 0o600 });
      try {
        await promisify(execFile)(options.sshExecutable ?? systemSshExecutable(), inspectionArguments(connection, knownHosts, globalHosts), {
          encoding: "utf8", timeout: INSPECT_TIMEOUT_MS, maxBuffer: 1024 * 1024, windowsHide: true, signal,
        });
      } catch {
        // BatchMode=yes stops at auth after OpenSSH has written the new key.
      }
      signal.throwIfAborted();
      return parseHostKeys(await readFile(knownHosts, "utf8"));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  } catch (error) {
    if (signal.aborted) throw error;
    return [];
  }
}

/** Appends confirmed keys to the `known_hosts` resolved by system SSH; never replaces an existing different key. */
export async function trustSshHostKeys(connection: SshConnection, keys: readonly SshHostKey[], signal: AbortSignal, options: SshHostKeyOptions = {}): Promise<void> {
  if (keys.length === 0) return;
  for (const key of keys) {
    if (!key.line || /[\r\n\0]/u.test(key.line) || parseHostKeys(key.line).length !== 1) {
      throw new RemoteConnectionError("host-key", desktopText("SSH 主机密钥格式无效，未修改系统 known_hosts", "Invalid SSH host key format; system known_hosts was not modified"));
    }
  }
  const path = knownHostsPath(await sshConfig(connection, signal, options));
  await secureRemoteDirectory(dirname(path));
  let current = "";
  try { current = await readFile(path, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (hasConflict(current, keys)) {
    throw new RemoteConnectionError("host-key", desktopText("SSH 主机密钥已改变；请核对指纹并在系统 SSH 中处理旧记录后重试，应用不会自动替换", "The SSH host key has changed; verify the fingerprint and remove the old entry in system SSH before retrying (the app will not replace it automatically)"));
  }
  const trusted = new Set(normalizeLines(current));
  const additions = keys.map(key => key.line).filter(line => !trusted.has(line));
  if (additions.length === 0) return;
  const separator = current.length === 0 || current.endsWith("\n") ? "" : "\n";
  await appendFile(path, `${separator}${additions.join("\n")}\n`, { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") await chmod(path, 0o600);
}
