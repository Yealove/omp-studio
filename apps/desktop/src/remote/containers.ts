import { execFile } from "../platform/shell-process.js";
import { promisify } from "node:util";
import { desktopText } from "../desktop-language-shared.js";
import { RemoteConnectionError } from "./errors.js";
import { listWslDistributions, wslCommandArgs, wslExecutable } from "./wsl.js";
import type { ContainerInventory, ContainerSummary, RemoteConnectionProfile } from "./shared.js";

const MAX_OUTPUT = 4 * 1024 * 1024;
const DOCKER_PS_ARGS = ["ps", "--no-trunc", "--format", "{{json .}}"];
const DOCKER_PS_COMMAND = "docker ps --no-trunc --format '{{json .}}'";
const CONTAINER_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u;

export type DockerHost = { readonly kind: "native" } | { readonly kind: "wsl"; readonly distro: string };

export interface InspectedContainer {
  readonly id: string;
  readonly name: string;
  readonly image: string;
  readonly running: boolean;
  readonly user?: string;
  readonly labels: Readonly<Record<string, string>>;
  /** A best-effort starting point for the container workspace picker. */
  readonly workspaceHint?: string;
}

interface DockerError extends Error {
  readonly code?: string;
  readonly stderr?: string;
}

const shellQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function stringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) if (typeof entry === "string") result[key] = entry;
  return result;
}

function parseLabels(value: unknown): Record<string, string> {
  if (value && typeof value === "object" && !Array.isArray(value)) return stringRecord(value);
  if (typeof value !== "string" || !value) return {};
  const result: Record<string, string> = {};
  for (const item of value.split(",")) {
    const separator = item.indexOf("=");
    if (separator > 0) result[item.slice(0, separator)] = item.slice(separator + 1);
  }
  return result;
}

function metadataEntries(labels: Readonly<Record<string, string>>): Array<Record<string, unknown>> {
  const raw = labels["devcontainer.metadata"];
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return (Array.isArray(parsed) ? parsed : [parsed]).filter((value): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value));
  } catch {
    return [];
  }
}

export function containerUserFrom(inspect: Pick<InspectedContainer, "user" | "labels">): string {
  for (const entry of [...metadataEntries(inspect.labels)].reverse()) {
    if (typeof entry.remoteUser === "string" && entry.remoteUser.trim()) return entry.remoteUser.trim();
  }
  return inspect.user?.trim() || "root";
}

function workspaceHintFrom(labels: Readonly<Record<string, string>>, mounts: unknown): string | undefined {
  for (const entry of [...metadataEntries(labels)].reverse()) {
    if (typeof entry.workspaceFolder === "string" && entry.workspaceFolder.startsWith("/")) return entry.workspaceFolder;
  }
  if (!Array.isArray(mounts)) return undefined;
  const bind = mounts.filter((mount): mount is { Type?: unknown; Destination?: unknown } => Boolean(mount) && typeof mount === "object");
  const preferred = bind.find(mount => typeof mount.Destination === "string" && mount.Destination.startsWith("/workspaces/"));
  if (preferred && typeof preferred.Destination === "string") return preferred.Destination;
  const candidate = bind.find(mount => mount.Type === "bind" && typeof mount.Destination === "string"
    && mount.Destination !== "/var/run/docker.sock" && !mount.Destination.startsWith("/etc/") && !mount.Destination.startsWith("/tmp/"));
  return candidate && typeof candidate.Destination === "string" ? candidate.Destination : undefined;
}

export function isDevcontainer(labels: Readonly<Record<string, string>>): boolean {
  return Object.keys(labels).some(key => key.startsWith("devcontainer."));
}

export function parseContainerList(output: string): ContainerSummary[] {
  const containers: ContainerSummary[] = [];
  for (const line of output.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    let row: Record<string, unknown>;
    try { row = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    const id = textOf(row.ID);
    if (!id) continue;
    const labels = parseLabels(row.Labels);
    const names = textOf(row.Names).split(",").map(value => value.trim()).filter(Boolean);
    containers.push({
      id,
      name: names[0] || id.slice(0, 12),
      image: textOf(row.Image),
      status: textOf(row.Status),
      devcontainer: isDevcontainer(labels),
    });
  }
  return containers;
}

export function parseContainerInspect(value: unknown): InspectedContainer {
  const row = (Array.isArray(value) ? value[0] : value) as Record<string, unknown> | undefined;
  if (!row || typeof row !== "object") throw new Error("Invalid container inspect output");
  const config = (row.Config && typeof row.Config === "object" ? row.Config : {}) as Record<string, unknown>;
  const state = (row.State && typeof row.State === "object" ? row.State : {}) as Record<string, unknown>;
  const labels = stringRecord(config.Labels);
  const id = textOf(row.Id);
  if (!id) throw new Error("Container inspect output has no ID");
  const workspaceHint = workspaceHintFrom(labels, row.Mounts);
  return {
    id,
    name: textOf(row.Name).replace(/^\//u, "") || id.slice(0, 12),
    image: textOf(config.Image),
    running: state.Running === true,
    ...(textOf(config.User).trim() ? { user: textOf(config.User).trim() } : {}),
    labels,
    ...(workspaceHint ? { workspaceHint } : {}),
  };
}

export function assertContainerId(value: unknown): asserts value is string {
  if (typeof value !== "string" || !CONTAINER_ID.test(value)) throw new RemoteConnectionError("configuration", desktopText("无效的容器 ID 或名称", "Invalid container ID or name"));
}

export function containerProfile(inspect: InspectedContainer, docker: DockerHost, previous?: RemoteConnectionProfile): RemoteConnectionProfile {
  const name = inspect.name || inspect.id.slice(0, 12);
  const lastDirectory = previous?.lastDirectory ?? inspect.workspaceHint;
  return {
    kind: "container",
    id: `container-${inspect.id}`,
    name,
    host: name,
    containerId: inspect.id,
    containerName: name,
    containerUser: containerUserFrom(inspect),
    ...(docker.kind === "wsl" && docker.distro ? { dockerDistro: docker.distro } : {}),
    networkMode: previous?.networkMode ?? "remote-first",
    ...(previous?.installationApproved ? { installationApproved: true } : {}),
    ...(lastDirectory ? { lastDirectory } : {}),
    ...(previous?.installRoot ? { installRoot: previous.installRoot } : {}),
    ...(previous?.platform ? { platform: previous.platform } : {}),
    ...(previous?.arch ? { arch: previous.arch } : {}),
  };
}

function dockerFailureText(error: unknown): string {
  if (error instanceof RemoteConnectionError) return error.message;
  const value = error as DockerError | undefined;
  if (value?.code === "ENOENT") return desktopText("未找到 Docker CLI。请安装 Docker Desktop 或 Docker Engine，并确认 docker 在 PATH 中。", "Docker CLI was not found. Install Docker Desktop or Docker Engine and make sure docker is on PATH.");
  const detail = `${value?.stderr ?? ""}\n${value?.message ?? String(error)}`.replaceAll("\0", "").trim();
  if (/Cannot connect to the Docker daemon|Is the docker daemon running|permission denied while trying to connect|error during connect/iu.test(detail)) {
    return desktopText("Docker 未运行，或当前用户无权访问 Docker daemon。请启动 Docker 后重试。", "Docker is not running, or this user cannot access the Docker daemon. Start Docker and try again.");
  }
  if (/No such container|is not running|container .* not found/iu.test(detail)) {
    return desktopText("容器不存在或已停止；请先启动容器再连接。", "The container does not exist or is stopped; start it and reconnect.");
  }
  return desktopText("无法访问 Docker，请检查 Docker 状态。", "Could not reach Docker. Check Docker status.") + (detail ? ` ${detail.slice(0, 300)}` : "");
}

const runExecFile = promisify(execFile) as (
  file: string,
  args: readonly string[],
  options: { encoding: "utf8"; windowsHide: true; timeout: number; maxBuffer: number },
) => Promise<{ stdout: string; stderr: string }>;

function execText(file: string, args: readonly string[], timeout = 15_000): Promise<string> {
  return runExecFile(file, args, { encoding: "utf8", windowsHide: true, timeout, maxBuffer: MAX_OUTPUT }).then(result => result.stdout);
}

function runDocker(docker: DockerHost, args: readonly string[]): Promise<string> {
  if (docker.kind === "wsl") {
    const file = wslExecutable();
    if (!file) throw new RemoteConnectionError("configuration", desktopText("未安装 WSL", "WSL is not installed"));
    return execText(file, wslCommandArgs(docker.distro, ["docker", ...args].map(shellQuote).join(" ")), 30_000);
  }
  return execText("docker", args);
}

async function defaultWslDockerDistro(): Promise<string | undefined> {
  if (process.platform !== "win32") return undefined;
  const inventory = await listWslDistributions().catch(() => undefined);
  const distributions = inventory?.distributions.filter(item => item.version === 2) ?? [];
  return (distributions.find(item => item.isDefault && item.running)
    ?? distributions.find(item => item.isDefault)
    ?? distributions.find(item => item.running)
    ?? distributions[0])?.name;
}

export async function listContainers(): Promise<ContainerInventory> {
  try {
    const output = await execText("docker", DOCKER_PS_ARGS);
    return { available: true, docker: "native", containers: parseContainerList(output) };
  } catch (nativeError) {
    if (process.platform === "win32") {
      const distro = await defaultWslDockerDistro();
      if (distro) {
        try {
          const file = wslExecutable();
          if (file) {
            const output = await execText(file, wslCommandArgs(distro, DOCKER_PS_COMMAND), 30_000);
            return { available: true, docker: "wsl", distro, containers: parseContainerList(output) };
          }
        } catch {
          // Report the native Docker failure; the WSL engine is only a fallback.
        }
      }
    }
    return { available: false, docker: "native", containers: [], message: dockerFailureText(nativeError) };
  }
}

export async function resolveContainer(id: string): Promise<{ docker: DockerHost; inspect: InspectedContainer }> {
  assertContainerId(id);
  try {
    const output = await runDocker({ kind: "native" }, ["inspect", "--type", "container", "--format", "{{json .}}", id]);
    return { docker: { kind: "native" }, inspect: parseContainerInspect(JSON.parse(output) as unknown) };
  } catch (nativeError) {
    const distro = await defaultWslDockerDistro();
    if (distro) {
      try {
        const docker = { kind: "wsl", distro } as const;
        const output = await runDocker(docker, ["inspect", "--type", "container", "--format", "{{json .}}", id]);
        return { docker, inspect: parseContainerInspect(JSON.parse(output) as unknown) };
      } catch {
        // Report the native failure unless the WSL Docker CLI found the container.
      }
    }
    throw new RemoteConnectionError("configuration", dockerFailureText(nativeError));
  }
}

export function dockerExecArgs(profile: Pick<RemoteConnectionProfile, "containerId" | "containerUser">, command: string, tty = false): string[] {
  assertContainerId(profile.containerId);
  const args = ["exec", tty ? "-it" : "-i"];
  if (profile.containerUser) args.push("-u", profile.containerUser);
  args.push(profile.containerId, "/bin/sh", "-c", 'eval "$(printf %s "$1" | base64 -d)"', "omp-studio", Buffer.from(command).toString("base64"));
  return args;
}

export function dockerExecCommand(profile: Pick<RemoteConnectionProfile, "containerId" | "containerUser">, command: string, tty = false): string {
  return ["docker", ...dockerExecArgs(profile, command, tty)].map(shellQuote).join(" ");
}

export function containerSpawn(profile: Pick<RemoteConnectionProfile, "containerId" | "containerUser" | "dockerDistro">, command: string, options?: { tty?: boolean }): { file: string; args: string[]; dispose(): void } {
  if (profile.dockerDistro) {
    const file = wslExecutable();
    if (!file) throw new RemoteConnectionError("configuration", desktopText("未安装 WSL", "WSL is not installed"));
    return { file, args: wslCommandArgs(profile.dockerDistro, dockerExecCommand(profile, command, options?.tty)), dispose() {} };
  }
  return { file: "docker", args: dockerExecArgs(profile, command, options?.tty), dispose() {} };
}
