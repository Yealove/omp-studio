import type { ClientContextScope } from "@omp-studio/client-contract";
import { REMOTE_CHANNELS } from "./shared.js";
import type { RemoteConnectionProfile } from "./shared.js";
import type { RemoteConnectionManager } from "./manager.js";
import { createRemoteService } from "./service.js";

interface Sender { getURL(): string; isDestroyed(): boolean; send(channel: string, payload: unknown): void; }
interface Ipc { handle(channel: string, listener: (event: { sender: Sender }, ...args: unknown[]) => unknown): void; removeHandler(channel: string): void; }

/**
 * Electron renderer adapter for the shared remote service. The service also
 * backs the desktop->Web Host bridge; only the channel plumbing lives here.
 */
export function registerRemoteIpc(options: { ipc: Ipc; manager: RemoteConnectionManager; isTrusted(sender: Sender): boolean; confirmDeployment?(profile: RemoteConnectionProfile): Promise<boolean>; installRuntime(id: string): Promise<{ installed: boolean }> }): { cancelPending(): Promise<void>; dispose(): void } {
  const { ipc } = options;
  let disposed = false;
  const senders = new Set<Sender>();
  const service = createRemoteService({
    manager: options.manager,
    installRuntime: options.installRuntime,
    ...(options.confirmDeployment === undefined ? {} : { confirmDeployment: options.confirmDeployment }),
  });
  const handle = (channel: string, action: string, input: (...args: unknown[]) => unknown = () => undefined): void => {
    ipc.handle(channel, (event, ...args) => {
      if (disposed || event.sender.isDestroyed() || !options.isTrusted(event.sender)) throw new Error("Untrusted remote workspace client");
      senders.add(event.sender);
      return service.invoke(action, input(...args));
    });
  };
  handle(REMOTE_CHANNELS.wslDistributions, "wsl.distributions");
  handle(REMOTE_CHANNELS.ensureWsl, "wsl.ensure", distro => ({ distro }));
  handle(REMOTE_CHANNELS.containers, "containers");
  handle(REMOTE_CHANNELS.ensureContainer, "container.ensure", id => ({ id }));
  handle(REMOTE_CHANNELS.list, "list");
  handle(REMOTE_CHANNELS.save, "save", profile => ({ profile }));
  handle(REMOTE_CHANNELS.remove, "remove", id => ({ id }));
  handle(REMOTE_CHANNELS.connect, "connect", (id, credentials) => ({ id, credentials }));
  handle(REMOTE_CHANNELS.approve, "approve", id => ({ id }));
  handle(REMOTE_CHANNELS.retryNetwork, "retryNetwork", id => ({ id }));
  handle(REMOTE_CHANNELS.installRuntime, "installRuntime", id => ({ id }));
  handle(REMOTE_CHANNELS.disconnect, "disconnect", id => ({ id }));
  handle(REMOTE_CHANNELS.select, "select", id => ({ id }));
  handle(REMOTE_CHANNELS.openContext, "context.open", (id, scope) => ({ id, scope: scope as ClientContextScope }));
  handle(REMOTE_CHANNELS.closeContext, "context.close", (id, contextId) => ({ id, contextId }));
  handle(REMOTE_CHANNELS.bootstrap, "bootstrap", (id, contextId) => ({ id, contextId }));
  handle(REMOTE_CHANNELS.query, "query", (id, request, contextId) => ({ id, request, contextId }));
  handle(REMOTE_CHANNELS.command, "command", (id, request, contextId) => ({ id, request, contextId }));
  handle(REMOTE_CHANNELS.directories, "directories", (id, path) => ({ id, path }));
  handle(REMOTE_CHANNELS.register, "register", (id, path) => ({ id, path }));
  const emit = (channel: string, payload: unknown): void => { for (const sender of senders) { if (sender.isDestroyed()) senders.delete(sender); else sender.send(channel, payload); } };
  const off = service.subscribe(event => {
    if (event.kind === "changed") emit(REMOTE_CHANNELS.changed, {});
    else if (event.kind === "event") emit(REMOTE_CHANNELS.event, { id: event.id, generation: event.generation, ...(event.contextId === undefined ? {} : { contextId: event.contextId }), event: event.event });
  });
  return {
    cancelPending: async () => {
      senders.clear();
      await service.cancelPending();
    },
    dispose() {
      disposed = true;
      off();
      service.dispose();
      for (const channel of Object.values(REMOTE_CHANNELS)) if (channel !== REMOTE_CHANNELS.event && channel !== REMOTE_CHANNELS.changed) ipc.removeHandler(channel);
    },
  };
}
