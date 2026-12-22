import type { ClientBootstrap, ClientCommandAccepted, ClientCommandRequest, ClientEvent, ClientQueryRequest, ClientQueryResponse, CommandName, QueryName, WorkspaceListReadModel } from "@omp-studio/client-contract";
import { desktopText } from "../desktop-language-shared.js";

export const REMOTE_CHANNELS = {
  gatewayCandidates: "omp-studio:remote:gateway.candidates", gatewayDecide: "omp-studio:remote:gateway.decide",
  openContext: "omp-studio:remote:open-context", closeContext: "omp-studio:remote:close-context",
  installRuntime: "omp-studio:remote:install-runtime",
  approve: "omp-studio:remote:approve", retryNetwork: "omp-studio:remote:retry-network",
  hostKeyRequest: "omp-studio:remote:host-key.request", hostKeyDecision: "omp-studio:remote:host-key.decision",
  wslDistributions: "omp-studio:remote:wsl-distributions", ensureWsl: "omp-studio:remote:ensure-wsl",
  containers: "omp-studio:remote:containers", ensureContainer: "omp-studio:remote:ensure-container",
  list: "omp-studio:remote:list", save: "omp-studio:remote:save", remove: "omp-studio:remote:remove", connect: "omp-studio:remote:connect", disconnect: "omp-studio:remote:disconnect", select: "omp-studio:remote:select",
  bootstrap: "omp-studio:remote:bootstrap", query: "omp-studio:remote:query", cancelQuery: "omp-studio:remote:cancel-query", command: "omp-studio:remote:command", directories: "omp-studio:remote:directories", register: "omp-studio:remote:register", event: "omp-studio:remote:event", changed: "omp-studio:remote:changed",
  forgetWorkspace: "omp-studio:remote:forget-workspace",
} as const;
export type RemoteNetworkMode = "remote-first" | "remote-only" | "local-only";
export type RemotePreparationStage = "probe" | "confirmation" | "download" | "upload" | "install" | "verify" | "configure" | "connect";
export type RemoteTargetKind = "ssh" | "wsl" | "container";
export type GatewayChoice = "disabled" | "on-host" | "on-target";
export type GatewayRestriction = "wildcard" | "unsafe-url" | "mixed" | "credentials" | "protocol" | "custom-compaction" | "source-disabled";
export type GatewayFailure = "unreachable" | "credentials" | "unauthorized" | "rate-limit" | "upstream" | "interrupted" | "timeout" | "sync";
export interface GatewayStatus {
  providerId: string;
  choice: GatewayChoice;
  state: "pending" | "ready" | "disabled" | "unreachable";
  error?: GatewayFailure;
  destinations?: string[];
}
export interface GatewayCandidate extends GatewayStatus {
  destinations: string[];
  apis: string[];
  restriction?: GatewayRestriction;
  canUseTarget: boolean;
}
export interface GatewayReview {
  version: string;
  candidates: GatewayCandidate[];
  migration: boolean;
}
export interface GatewaySelection {
  version: string;
  decisions: { providerId: string; choice: GatewayChoice }[];
}
export interface WslDistribution { name: string; version: 1 | 2; running: boolean; isDefault: boolean; }
export interface WslInventory { available: boolean; distributions: WslDistribution[]; }
export interface ContainerSummary { id: string; name: string; image: string; status: string; devcontainer: boolean; }
export interface ContainerInventory { available: boolean; docker?: "native" | "wsl"; distro?: string; containers: ContainerSummary[]; message?: string; }
export function targetNoun(profile?: { kind?: RemoteTargetKind }): string {
  return profile?.kind === "wsl" ? "WSL" : profile?.kind === "container" ? desktopText("容器", "Container") : "SSH";
}
export function remoteWorkspaceName(value: unknown): string | undefined {
  const name = typeof value === "string" ? value.trim() : "";
  return name && name.length <= 80 ? name : undefined;
}
export interface RemoteWorkspaceBookmark {
  workspaceId: string;
  name: string;
  root: string;
  lastOpenedAt?: string;
}
export interface RemoteConnectionProfile {
  kind?: RemoteTargetKind; distro?: string;
  id: string; name: string; host: string; user?: string; port?: number;
  /** Container targets are attached to an existing running container. */
  containerId?: string; containerName?: string; containerUser?: string; dockerDistro?: string;
  /** Detected information retained for display; never a user-supplied requirement. */
  platform?: "linux" | "win32" | "darwin";
  arch?: string; authMode?: "agent" | "password";
  installRoot?: string; networkMode?: RemoteNetworkMode; localProxyUrl?: string;
  installationApproved?: boolean; lastDirectory?: string;
  workspaces?: RemoteWorkspaceBookmark[];
}
export interface RemoteCredentials { password: string; }
export interface SshHostKeyEntry {
  readonly host: string;
  readonly type: string;
  readonly fingerprint: string;
}
export interface SshHostKeyRequest {
  readonly token: string;
  readonly id: string;
  readonly name: string;
  readonly account?: string;
  readonly keys: readonly SshHostKeyEntry[];
}
export interface RemoteConnectionStatus {
  id: string;
  state: "disconnected" | "connecting" | "awaiting-approval" | "recovering" | "degraded" | "synchronizing" | "connected" | "failed";
  message?: string;
  arch?: string;
  generation?: number;
  attempt?: number;
  maxAttempts?: number;
  retryAt?: number;
  hostRestarted?: boolean;
  operation?: "installing-runtime";
  stage?: RemotePreparationStage;
  platform?: "linux" | "win32" | "darwin";
  installRoot?: string;
  receivedBytes?: number;
  totalBytes?: number;
  networkRoute?: "remote" | "local";
  gateway?: GatewayStatus[];
  gatewayPrompt?: boolean;
  gatewayRefresh?: "applied" | "pending-verification" | "not-needed";
  networkMessage?: string;
  timeTravelSync?: "pending" | "synced" | "unsupported" | "error";
}
export interface RemoteInventory { profiles: RemoteConnectionProfile[]; statuses: RemoteConnectionStatus[]; activeId?: string | null; }
export interface RemoteDirectoryList { path: string; parent: string; directories: { name: string; path: string }[]; }
export interface RemoteApi {
  gatewayCandidates?(id: string): Promise<GatewayReview>;
  gatewayDecide?(id: string, selection: GatewaySelection): Promise<GatewayReview>;
  wslDistributions?(): Promise<WslInventory>;
  ensureWsl?(distro: string): Promise<RemoteConnectionProfile>;
  containers?(): Promise<ContainerInventory>;
  ensureContainer?(id: string): Promise<RemoteConnectionProfile>;
  list(): Promise<RemoteInventory>;
  save(profile: Omit<RemoteConnectionProfile, "id"> & { id?: string }): Promise<RemoteConnectionProfile>;
  remove(id: string): Promise<void>;
  connect(id: string, credentials?: RemoteCredentials): Promise<void>;
  approveDeployment(id: string): Promise<void>;
  retryNetwork(id: string): Promise<void>;
  installRuntime(id: string): Promise<{ installed: boolean }>;
  disconnect(id: string): Promise<void>;
  select(id: string | null): Promise<void>;
  openContext?(id: string, scope: import("@omp-studio/client-contract").ClientContextScope): Promise<string>;
  closeContext?(id: string, contextId: string): Promise<void>;
  bootstrap(id: string, contextId?: string): Promise<ClientBootstrap>;
  query<T extends QueryName>(id: string, request: ClientQueryRequest<T>, contextId?: string, readId?: string): Promise<ClientQueryResponse<T>>;
  cancelQuery?(readId: string): Promise<void>;
  command<T extends CommandName>(id: string, request: ClientCommandRequest<T>, contextId?: string): Promise<ClientCommandAccepted<T>>;
  directories(id: string, path?: string): Promise<RemoteDirectoryList>;
  register(id: string, path: string, name?: string): Promise<WorkspaceListReadModel>;
  forgetWorkspace?(id: string, workspaceId: string): Promise<void>;
  onHostKeyRequest?(listener: (request: SshHostKeyRequest) => void): () => void;
  decideHostKey?(token: string, approved: boolean): Promise<void>;
  onEvent(listener: (event: { id: string; generation: number; contextId?: string; event: ClientEvent }) => void): () => void;
  onChanged(listener: () => void): () => void;
}

/**
 * Events forwarded from the desktop-owned remote manager to the Web Host.
 * Declared beside the transport API so the browser-side type graph does not
 * have to pull in the manager/service implementation.
 */
export type RemoteServiceEvent =
  | {
      kind: "event";
      id: string;
      generation: number;
      contextId?: string;
      event: ClientEvent;
    }
  | { kind: "changed" }
  | {
      kind: "terminal";
      owner: string;
      event:
        | { kind: "data"; id: string; data: string }
        | { kind: "exit"; id: string };
    };
