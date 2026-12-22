import { randomUUID } from "node:crypto";
import type { ClientContextScope, ClientTransport } from "@omp-studio/client-contract";
import { parseClientCommandRequest, parseClientQueryRequest } from "@omp-studio/transport-desktop";
import { isLocalResidentManagement } from "../resident-cleanup-shared.js";
import { listWslDistributions } from "./wsl.js";
import type { LiveRemote, RemoteConnectionManager } from "./manager.js";
import type {
  RemoteConnectionProfile,
  RemoteCredentials,
  RemoteServiceEvent,
} from "./shared.js";
import { RemoteOperationError } from "./wire.js";
import { desktopText } from "../desktop-language-shared.js";
import type { RemoteTerminalManager } from "./terminal.js";
import {
  parseCreateInput,
  parseDisposeInput,
  parseResizeInput,
  parseWriteInput,
} from "../terminal-shared.js";

export type { RemoteServiceEvent } from "./shared.js";

/**
 * Transport-neutral remote-target surface shared by the Electron renderer IPC
 * and the desktop->Host bridge that serves the Web workbench.
 *
 * Requests arrive as JSON: `action` plus an action-specific `input`. Command
 * outcomes keep the renderer contract (`{ok, accepted|error}`) so both
 * transports unwrap them identically.
 */

export interface RemoteServiceOptions {
  manager: RemoteConnectionManager;
  installRuntime(id: string): Promise<{ installed: boolean }>;
  confirmDeployment?(profile: RemoteConnectionProfile): Promise<boolean>;
  /** Forwards web-owned terminals through the desktop's remote terminal manager. */
  terminals?: RemoteTerminalManager;
}

export interface RemoteService {
  invoke(action: string, input?: unknown): Promise<unknown>;
  subscribe(listener: (event: RemoteServiceEvent) => void): () => void;
  cancelPending(): Promise<void>;
  dispose(): void;
}

interface ContextEntry {
  id: string;
  generation: number;
  transport: ClientTransport;
  off: () => void;
}

interface ConnectingAttempt {
  controller: AbortController;
  clearCredentials(): void;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};

const requiredString = (value: unknown, field: string): string => {
  if (typeof value !== "string" || !value)
    throw new Error(desktopText(`缺少 ${field}`, `Missing ${field}`));
  return value;
};

export function createRemoteService(
  options: RemoteServiceOptions,
): RemoteService {
  const { manager } = options;
  const listeners = new Set<(event: RemoteServiceEvent) => void>();
  const contexts = new Map<string, ContextEntry>();
  const connecting = new Map<string, ConnectingAttempt>();
  const terminalWindows = new Map<string, number>();
  let terminalSequence = 0;
  let disposed = false;

  const emit = (event: RemoteServiceEvent): void => {
    for (const listener of listeners) listener(event);
  };

  const contextTarget = (id: string, contextId: unknown): ClientTransport => {
    const remote = manager.get(id);
    if (contextId === undefined) return remote.transport;
    const entry = contexts.get(String(contextId));
    if (!entry || entry.id !== id || entry.generation !== remote.generation)
      throw new Error(
        desktopText(
          "对话上下文需要重新连接",
          "Conversation context needs reconnection",
        ),
      );
    return entry.transport;
  };

  const pruneContexts = (onlyId?: string): void => {
    for (const [contextId, entry] of contexts) {
      if (onlyId !== undefined && entry.id !== onlyId) continue;
      let alive = false;
      if (typeof manager.get === "function") {
        try {
          alive = manager.get(entry.id).generation === entry.generation;
        } catch {
          alive = false;
        }
      }
      if (!alive) {
        contexts.delete(contextId);
        entry.off();
        void entry.transport.close().catch(() => {});
      }
    }
  };

  const read = async <T>(
    id: unknown,
    action: (remote: LiveRemote) => Promise<T>,
  ): Promise<T> => {
    const name = requiredString(id, "id");
    const remote = manager.get(name);
    const generation = remote.generation;
    const result = await action(remote);
    if (manager.get(name) !== remote || remote.generation !== generation)
      throw new Error(
        desktopText(
          "工作位置的连接已改变，请重新同步",
          "The execution target connection changed. Please synchronize again.",
        ),
      );
    return result;
  };

  const cancelPending = async (): Promise<void> => {
    for (const attempt of connecting.values()) {
      attempt.controller.abort();
      attempt.clearCredentials();
    }
    connecting.clear();
    for (const entry of contexts.values()) {
      entry.off();
      await entry.transport.close().catch(() => {});
    }
    contexts.clear();
    await manager.cancelPending();
  };

  const disposeTerminals = (): void => {
    if (!options.terminals) return;
    for (const windowId of terminalWindows.values())
      options.terminals.disposeWindow(windowId);
    terminalWindows.clear();
  };

  const connect = async (input: unknown): Promise<void> => {
    const value = asRecord(input);
    const name = requiredString(value.id, "id");
    const credentials = value.credentials as RemoteCredentials | undefined;
    if (connecting.has(name)) {
      if (credentials) credentials.password = "";
      throw new Error(
        desktopText("此连接正在准备中", "This connection is still being prepared"),
      );
    }
    const attempt: ConnectingAttempt = {
      controller: new AbortController(),
      clearCredentials: () => {
        if (credentials) credentials.password = "";
      },
    };
    connecting.set(name, attempt);
    let stopWaiting: (() => void) | undefined;
    try {
      await manager.list();
      attempt.controller.signal.throwIfAborted();
      const cancelled = new Promise<false>((resolve) => {
        const onAbort = () => resolve(false);
        attempt.controller.signal.addEventListener("abort", onAbort, {
          once: true,
        });
        stopWaiting = () =>
          attempt.controller.signal.removeEventListener("abort", onAbort);
      });
      const confirmed = options.confirmDeployment
        ? await Promise.race([
            options.confirmDeployment(manager.profile(name)),
            cancelled,
          ])
        : true;
      if (!confirmed || attempt.controller.signal.aborted || disposed)
        throw new Error(desktopText("连接已取消", "Connection cancelled"));
      await manager.connect(name, credentials, attempt.controller.signal);
    } finally {
      stopWaiting?.();
      if (connecting.get(name) === attempt) connecting.delete(name);
      if (credentials && typeof credentials === "object")
        credentials.password = "";
    }
  };

  const invokeTerminal = async (
    action: string,
    input: unknown,
  ): Promise<unknown> => {
    const terminals = options.terminals;
    if (!terminals)
      throw new Error(
        desktopText(
          "远程终端仅在桌面端可用",
          "Remote terminals are available in the desktop app",
        ),
      );
    const value = asRecord(input);
    if (action === "terminal.disposeAll") {
      disposeTerminals();
      return;
    }
    const owner = requiredString(value.owner, "owner");
    let windowId = terminalWindows.get(owner);
    if (windowId === undefined) {
      windowId = -(++terminalSequence);
      terminalWindows.set(owner, windowId);
    }
    if (action === "terminal.create") {
      const request = parseCreateInput(value.request);
      if (!request.targetId || !request.workspaceId)
        throw new Error(
          desktopText(
            "远程终端需要目标和工作区",
            "A remote terminal needs a target and workspace",
          ),
        );
      return terminals.create(
        windowId,
        request.targetId,
        request.workspaceId,
        {
          cols: request.cols,
          rows: request.rows,
          flowControl: false,
          ...(request.command === undefined ? {} : { command: request.command }),
        },
        {
          onData: (event) =>
            emit({
              kind: "terminal",
              owner,
              event: {
                kind: "data",
                id: event.id,
                data: event.data,
              },
            }),
          onExit: ({ id }) =>
            emit({ kind: "terminal", owner, event: { kind: "exit", id } }),
        },
      );
    }
    if (action === "terminal.write") {
      const { id, data } = parseWriteInput(value.request);
      terminals.write(windowId, id, data);
      return;
    }
    if (action === "terminal.resize") {
      const { id, cols, rows } = parseResizeInput(value.request);
      terminals.resize(windowId, id, cols, rows);
      return;
    }
    if (action === "terminal.dispose") {
      const { id } = parseDisposeInput(value.request);
      terminals.dispose(windowId, id);
      return;
    }
    throw new Error(`Unknown remote terminal operation: ${action}`);
  };

  const invoke = async (action: string, raw?: unknown): Promise<unknown> => {
    if (disposed)
      throw new Error(
        desktopText("远程工作位置已关闭", "Remote targets are closed"),
      );
    if (action.startsWith("terminal.")) return invokeTerminal(action, raw);
    const input = asRecord(raw);
    switch (action) {
      case "wsl.distributions":
        return listWslDistributions();
      case "wsl.ensure":
        return manager.ensureWsl(requiredString(input.distro, "distro"));
      case "containers":
        return manager.listContainers();
      case "container.ensure":
        return manager.ensureContainer(requiredString(input.id, "id"));
      case "list":
        return manager.list();
      case "save":
        return manager.save(
          input.profile as Omit<RemoteConnectionProfile, "id"> & {
            id?: string;
          },
        );
      case "remove": {
        const name = requiredString(input.id, "id");
        try {
          return await manager.remove(name);
        } finally {
          pruneContexts(name);
        }
      }
      case "connect":
        return connect(input);
      case "approve":
        return manager.approveDeployment(requiredString(input.id, "id"));
      case "retryNetwork":
        return read(input.id, (remote) =>
          remote.transport.peer.request("network.reset"),
        );
      case "installRuntime":
        return options.installRuntime(requiredString(input.id, "id"));
      case "disconnect": {
        const name = requiredString(input.id, "id");
        const attempt = connecting.get(name);
        if (attempt) {
          attempt.controller.abort();
          attempt.clearCredentials();
        }
        try {
          return await manager.disconnect(name);
        } finally {
          pruneContexts(name);
        }
      }
      case "select":
        return manager.select(
          input.id === null || input.id === undefined
            ? null
            : requiredString(input.id, "id"),
        );
      case "context.open": {
        const name = requiredString(input.id, "id");
        const remote = manager.get(name);
        const generation = remote.generation;
        const transport = await remote.transport.openContext(
          input.scope as ClientContextScope,
        );
        if (
          disposed ||
          manager.get(name) !== remote ||
          remote.generation !== generation
        ) {
          await transport.close();
          throw new Error(
            desktopText(
              "打开对话时连接已改变",
              "Connection changed while opening the conversation",
            ),
          );
        }
        const contextId = randomUUID();
        const off = transport.subscribe({ scope: "all" }, (event) =>
          emit({ kind: "event", id: name, generation, contextId, event }),
        );
        contexts.set(contextId, { id: name, generation, transport, off });
        return contextId;
      }
      case "context.close": {
        const entry = contexts.get(String(input.contextId));
        if (!entry || entry.id !== requiredString(input.id, "id")) return;
        contexts.delete(String(input.contextId));
        entry.off();
        await entry.transport.close();
        return;
      }
      case "bootstrap": {
        const name = requiredString(input.id, "id");
        return read(name, (remote) =>
          (input.contextId === undefined
            ? remote.transport
            : contextTarget(name, input.contextId)
          ).bootstrap(),
        );
      }
      case "query": {
        const name = requiredString(input.id, "id");
        const request = parseClientQueryRequest(input.request);
        if (isLocalResidentManagement(request.queryName)) throw new RemoteOperationError("Local process management is unavailable on remote connections");
        return read(name, () =>
          contextTarget(name, input.contextId).query(request),
        );
      }
      case "command": {
        const name = requiredString(input.id, "id");
        manager.assertWritable(name);
        const transport = contextTarget(name, input.contextId);
        const command = parseClientCommandRequest(input.request);
        if (isLocalResidentManagement(command.commandName)) throw new RemoteOperationError("Local process management is unavailable on remote connections");
        try {
          return { ok: true, accepted: await transport.command(command) };
        } catch (error) {
          return {
            ok: false,
            error: {
              code:
                error instanceof RemoteOperationError
                  ? "UNAVAILABLE"
                  : "OUTCOME_UNKNOWN",
              message:
                error instanceof Error
                  ? error.message
                  : desktopText(
                      "命令结果未知；未自动重发，请重新连接核对",
                      "Command outcome is unknown; it was not resent — reconnect to verify",
                    ),
            },
          };
        }
      }
      case "directories":
        return read(input.id, (remote) =>
          remote.transport.peer.request(
            "directories",
            typeof input.path === "string" ? { path: input.path } : {},
          ),
        );
      case "register": {
        const name = requiredString(input.id, "id");
        const path = requiredString(input.path, "path");
        manager.assertWritable(name);
        return manager
          .get(name)
          .transport.registerWorkspace(path)
          .then(async (result) => {
            await manager.rememberDirectory(name, path);
            return result;
          });
      }
      default:
        throw new Error(`Unknown remote operation: ${action}`);
    }
  };

  const offEvent = manager.onEvent((event) => {
    if (disposed) return;
    emit({
      kind: "event",
      id: event.id,
      generation: event.generation,
      event: event.event,
    });
  });
  const offChanged = manager.onChanged(() => {
    if (disposed) return;
    pruneContexts();
    emit({ kind: "changed" });
  });

  return {
    invoke,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    cancelPending,
    dispose() {
      if (disposed) return;
      disposed = true;
      offEvent();
      offChanged();
      for (const entry of contexts.values()) {
        entry.off();
        void entry.transport.close().catch(() => {});
      }
      contexts.clear();
      for (const attempt of connecting.values()) {
        attempt.controller.abort();
        attempt.clearCredentials();
      }
      connecting.clear();
      listeners.clear();
      disposeTerminals();
      void cancelPending().catch(() => {});
    },
  };
}
