import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { CLIENT_CONTRACT_VERSION, type ClientTransport } from "@omp-studio/client-contract";
import {
  createProductionHostFactory,
  pendingRuntimeArtifact,
  type ProductionHostOptions,
} from "../host-factory.js";
import { desktopPaths } from "../platform/desktop-paths.js";
import { desktopText, setDesktopLanguage } from "../desktop-language-shared.js";
import { serveLocalChannel, type HostCall } from "./local-channel.js";
import { HostControl, isViewCommand } from "./control.js";
import { SharedTerminals } from "./terminals.js";
import { startWebServer, lanAddresses } from "./server.js";
import type { WebStatus } from "./shared.js";
import type { WebRemoteBridge } from "./shared.js";
import type { SharedRemoteTerminals } from "./terminals.js";
import type { RemoteServiceEvent } from "../remote/shared.js";
import type { RemoteService } from "../remote/service.js";
import type { TerminalSessionInfo } from "../terminal-shared.js";
import { HostArtifactUploads } from "./artifacts.js";
import { activeArtifactLibrary } from "../artifact-library.js";
import type { RemotePeer } from "../remote/wire.js";
import { TransientMemoryCredentials } from "../memory-credentials.js";
import { desktopConversationViews } from "../desktop-performance.js";
import { createStartupProgress } from "../startup-progress.js";
import { windowsPrivateWorkingSets } from "../platform/windows-process-memory.js";
import { watchProcess } from "./process-lifetime.js";
import { readListenerConfig } from "./host-mode.js";
import { WebPasswordStore } from "./password.js";
import { DEFAULT_WEB_PORT } from "./shared.js";

export type SharedHostDesktopHooks = Pick<ProductionHostOptions,
  "pickDirectory" | "openUrl" | "revealDirectory" | "systemFiles" | "onPtyInputWait" | "memoryCredentials"
> & {
  /** Present only while the desktop app owns the remote manager. */
  remote?: () => RemoteService | undefined;
  startupProgress?: ReturnType<typeof createStartupProgress>;
};

export async function startSharedHost(
  options: ProductionHostOptions & {
    rendererDirectory: string;
    port?: number;
    /** Set only for a desktop-owned daemon. No network listener until explicit promotion. */
    desktopPid?: number;
    bundleVersion?: string;
    desktopHooks?: SharedHostDesktopHooks;
  },
) {
  let desktop: RemotePeer | undefined;
  const instanceId = randomUUID();
  const control = new HostControl();
  const syncedCredentials = options.desktopHooks?.memoryCredentials ? undefined : new TransientMemoryCredentials();
  syncedCredentials?.replace([]);
  const desktopCall = <T>(action: string, input?: unknown): Promise<T> => {
    if (!desktop)
      return Promise.reject(
        new Error(desktopText("请打开桌面程序使用此系统操作", "Open the desktop app to use this system action")),
      );
    return desktop.request("host.call", { action, input });
  };
  const remoteListeners = new Set<(event: RemoteServiceEvent) => void>();
  const remote: WebRemoteBridge = {
    invoke(action, input) {
      if (!desktop)
        return Promise.reject(
          new Error(
            desktopText(
              "远程工作位置需要桌面端运行",
              "Remote execution targets require the desktop app",
            ),
          ),
        );
      return desktop.request(
        "host.call",
        {
          action: "remote.call",
          input: { action, input },
        },
        30 * 60_000,
      );
    },
    subscribe(listener) {
      remoteListeners.add(listener);
      return () => {
        remoteListeners.delete(listener);
      };
    },
  };
  const desktopHooks: SharedHostDesktopHooks = options.desktopHooks ?? {
    pickDirectory: () => desktopCall("pickDirectory"),
    onPtyInputWait: wait => { if (desktop) void desktopCall("ptyInputWait", wait).catch(() => {}); },
    openUrl: async url => { if (desktop) await desktopCall("openUrl", url); },
    revealDirectory: (path) => desktopCall("revealDirectory", path),
    systemFiles: {
      knownFolders: () => desktop ? desktopCall("knownFolders") : Promise.resolve(undefined),
      trash: (path) => desktopCall("trash", path),
    },
  };
  const startup = desktopHooks.startupProgress ?? createStartupProgress(snapshot => {
    try { desktop?.publish({ kind: "startup.changed", snapshot }); }
    catch { /* A detached desktop can read the current step on reconnect. */ }
  });
  const factory = createProductionHostFactory({
    ...options,
    ...desktopHooks,
    reportStartup: startup.report,
    ...(syncedCredentials ? { memoryCredentials: syncedCredentials } : {}),
    managedBrowser: true,
    openUrl: async url => {
      control.authorizeUrl(url);
      await desktopHooks.openUrl?.(url);
    },
  });
  const composition = await factory.create();
  let currentOwner = control.state.owner?.id;
  const offOwner = control.subscribe(state => {
    if (currentOwner && currentOwner !== state.owner?.id) composition.pausePendingSubmissions?.();
    currentOwner = state.owner?.id;
  });
  const forwardedTerminals: SharedRemoteTerminals = {
    create: (owner, request) =>
      remote.invoke("terminal.create", {
        owner,
        request,
      }) as Promise<TerminalSessionInfo>,
    write: (owner, request) =>
      remote.invoke("terminal.write", { owner, request }),
    resize: (owner, request) =>
      remote.invoke("terminal.resize", { owner, request }),
    dispose: (owner, request) =>
      remote.invoke("terminal.dispose", { owner, request }),
    disposeAll: () => remote.invoke("terminal.disposeAll"),
  };
  const terminals = new SharedTerminals(
    (id) => factory.resolveWorkspaceCwd(id),
    undefined,
    forwardedTerminals,
  );
  const offRemoteEvents = remote.subscribe((event) => {
    if (event.kind === "terminal") terminals.remoteEvent(event);
  });
  const stateDirectory = desktopPaths().stateRoot;
  const password = new WebPasswordStore(join(stateDirectory, "web", "password.json"));
  await password.load();
  const common = {
    host: composition.transport,
    ...(composition.openView
      ? { openView: () => composition.openView!() }
      : {}),
    control,
    terminals,
    remote,
    password,
    stateDirectory,
    rendererDirectory: options.rendererDirectory,
  };
  type Listener = Awaited<ReturnType<typeof startWebServer>>;
  const configPath = join(stateDirectory, "web", "listener.json");
  let listener: Listener | undefined;
  let promoting: Promise<Listener> | undefined;
  const startListener = async (ip: string, port: number): Promise<Listener> => {
    const next = await startWebServer({ ...common, ip, port });
    if (port > 0) {
      try {
        await writeFile(configPath, JSON.stringify({ ip, port: next.port }), { mode: 0o600 });
      } catch (error) {
        await next.close();
        throw error;
      }
    }
    listener = next;
    return next;
  };
  const enableWeb = async (override?: { ip?: string; port?: number }) => {
    if (listener && !override) return listener;
    // Keep one AuthorityLock, pool and control version through the promotion.
    promoting ??= (async () => {
      const config = await readListenerConfig(configPath);
      return startListener(
        override?.ip ?? config.ip ?? "0.0.0.0",
        override?.port ?? options.port ?? config.port ?? DEFAULT_WEB_PORT,
      );
    })().finally(() => { promoting = undefined; });
    return promoting;
  };
  try {
    if (!options.desktopPid) await enableWeb();
  } catch (error) {
    await listener?.close();
    await terminals.close();
    await composition.shutdown();
    throw error;
  }
  const status = (): WebStatus => ({
    origin: listener?.origin ?? "",
    ip: listener?.ip ?? "0.0.0.0",
    port: listener?.port ?? options.port ?? DEFAULT_WEB_PORT,
    secure: listener?.secure ?? false,
    ...(listener?.fingerprint ? { fingerprint: listener.fingerprint } : {}),
    addresses: lanAddresses(),
    devices: listener?.adapter.devices() ?? [],
    control: control.state,
    password: password.configured,
  });
  let closing: Promise<void> | undefined;
  let stopping = false;
  let changingListener = false;
  const channel = await serveLocalChannel(stateDirectory, (peer) => {
    let view: Promise<ClientTransport> | undefined;
    const rootView = () =>
      (view ??=
        composition.openView?.() ?? Promise.resolve(composition.transport));
    const uploads = new HostArtifactUploads(
      join(stateDirectory, "web", "uploads"),
    );
    const offRemoteBridge = peer.onEvent((event) => {
      const value = event as {
        kind?: unknown;
        event?: RemoteServiceEvent;
      };
      if (value.kind !== "remote.bridge" || value.event === undefined) return;
      for (const listener of remoteListeners) listener(value.event);
    });
    const id = randomUUID();
    let disconnected = false;
    const contexts = new Map<string, ClientTransport>();
    const subscriptions = new Map<string, () => void>();
    const offControl = control.subscribe((state) =>
      peer.publish({ kind: "control.changed", control: state }),
    );
    const offTerminal = terminals.subscribe((event) =>
      peer.publish(
        event.kind === "terminal.changed"
          ? { kind: "terminal.snapshot", rows: terminals.list() }
          : event,
      ),
    );
    peer.onClose(() => {
      disconnected = true;
      desktopConversationViews.remove(peer);
      if (desktop === peer) desktop = undefined;
      void uploads.close();
      offControl();
      offTerminal();
      offRemoteBridge();
      control.release(id);
      for (const off of subscriptions.values()) off();
      for (const context of contexts.values()) void context.close();
      void view?.then((root) => root.close());
    });
    return async ({
      action,
      input,
      contextId,
      version,
    }: HostCall, signal?: AbortSignal): Promise<unknown> => {
      if (stopping) throw new Error(desktopText("Host 正在停止", "Host is stopping"));
      const target = async () => {
        const transport = contextId
          ? contexts.get(contextId)
          : await rootView();
        if (!transport) throw new Error(desktopText("对话上下文已关闭，请重新打开对话", "Conversation context is closed; reopen the conversation"));
        return transport;
      };
      switch (action) {
        case "desktop.attach":
          if (!listener && options.desktopPid !== input?.pid)
            throw new Error(desktopText("另一桌面实例正在使用此 Host", "Another desktop owns this Host"));
          desktop = peer;
          desktopConversationViews.registerWindow(peer, true);
          return startup.current();
        case "desktop.detach":
          if (desktop !== peer) return { stopping: false };
          if (promoting) await promoting.catch(() => {});
          if (listener) return { stopping: false };
          await prepareStop({ force: true });
          setImmediate(() => void close());
          return { stopping: true };
        case "confirmClose":
          return composition.confirmClose?.() ?? true;
        case "inputPreferences":
          return composition.inputPreferences?.();
        case "metrics.workingSets":
          return [...await windowsPrivateWorkingSets(input.pids)];
        case "memory.credentials":
          syncedCredentials?.replace(input);
          return;
        case "view.report":
          return desktopConversationViews.report(peer, input);
        case "artifacts.state":
          return activeArtifactLibrary().state();
        case "artifacts.list":
          return activeArtifactLibrary().list(input);
        case "artifacts.resolve":
          return activeArtifactLibrary().resolve(input);
        case "artifacts.copy": {
          const { id, destination } = (input ?? {}) as { id?: unknown; destination?: unknown };
          if (typeof id !== "string" || typeof destination !== "string") throw new Error("Invalid artifact copy request");
          return activeArtifactLibrary().copyTo(id, destination);
        }
        case "artifacts.readText":
          return activeArtifactLibrary().readText(input);
        case "artifacts.findByRunId":
          return activeArtifactLibrary().findByRunId(input);
        case "artifacts.append":
          control.assert(id, version);
          return uploads.append(input.id, input.data);
        case "artifacts.finish":
          control.assert(id, version);
          return uploads.finish(input);
        case "artifacts.abort":
          return uploads.abort(input);
        case "identity":
          return {
            id,
            control: control.state,
            bundleVersion: options.bundleVersion,
            contractVersion: CLIENT_CONTRACT_VERSION,
            features: ["desktop.attach", "context.open", "language", "memory.credentials"],
            pid: process.pid, instanceId, authorityEpoch: composition.authority!.authorityEpoch,
            shared: Boolean(listener),
          };
        case "control.take":
          if (input?.onlyIfFree && (control.state.owner || version !== control.state.version)) return control.state;
          return control.take(
            id,
            typeof input?.name === "string" ? input.name : "Desktop",
          );
        case "control.release":
          control.release(id);
          return;
        case "status":
          if (input?.waitForRuntime) await composition.whenRuntimeReady?.();
          return {
            ...status(),
            busy: composition.isBusy() || terminals.busy,
            scheduledPromptsCount: composition.scheduledPromptsCount?.() ?? 0,
            runtimeStatus: composition.status,
            cwd: factory.activeWorkspaceCwd(),
            restartBlocker: terminals.busy
              ? desktopText("请先关闭正在运行的终端，再重启更新。", "Close running terminals before restarting to update.")
              : factory.updateRestartBlocker(),
          };
        case "bootstrap":
          return (await target()).bootstrap();
        case "query":
          return (await target()).query(input, signal);
        case "subscribe": {
          const key = contextId ?? "";
          const acceptHistoryChanged = Boolean(
            input && typeof input === "object" && "historyEvents" in input && input.historyEvents === true,
          );
          subscriptions.get(key)?.();
          subscriptions.set(
            key,
            (await target()).subscribe(
              { scope: "all" },
              (event) => peer.publish({ kind: "host.event", contextId: key, event }),
              ...(acceptHistoryChanged ? [{ acceptHistoryChanged: true }] : []),
            ),
          );
          return { ok: true };
        }
        case "context.open": {
          if (!composition.transport.openContext)
            throw new Error("Contexts are unavailable");
          const context = await composition.transport.openContext(input);
          if (disconnected) {
            await context.close();
            throw new Error("Client disconnected");
          }
          const contextId = randomUUID();
          contexts.set(contextId, context);
          return { contextId };
        }
        case "context.close":
          subscriptions.get(contextId!)?.();
          subscriptions.delete(contextId!);
          await contexts.get(contextId!)?.close();
          contexts.delete(contextId!);
          return;
        case "workspace.path":
          return factory.resolveWorkspaceCwd(input.workspaceId);
        case "language":
          setDesktopLanguage(input);
          return;
        case "terminals.list":
          return terminals.list();
        case "terminals.recordingStatus":
          return terminals.record("status", input);
        case "web.enable":
          await enableWeb();
          return status();
        case "web.pair":
          return (listener ?? await enableWeb()).pair();
        case "web.password.set": {
          if (
            !input ||
            !("password" in input) ||
            (input.password !== null && typeof input.password !== "string")
          )
            throw new Error("Invalid Web access password request");
          const value = input.password;
          await password.set(value === null ? null : value);
          await listener?.revokePasswordSessions();
          return status();
        }
        case "web.revoke":
          await listener?.adapter.revokeDevice(input.id);
          return;
        case "web.rename":
          await listener?.adapter.renameDevice(input.id, input.name);
          return;
        case "web.certificate":
          return listener?.certificate?.toString("base64");
        case "web.listen": {
          if (changingListener)
            throw new Error(desktopText("网络访问正在切换，请稍候", "Network access is already changing"));
          changingListener = true;
          try {
            const config = await readListenerConfig(configPath);
            const ip = typeof input?.ip === "string" && input.ip.trim()
              ? input.ip.trim()
              : listener?.ip ?? config.ip ?? "0.0.0.0";
            const port = input?.port === undefined
              ? listener?.port ?? options.port ?? config.port ?? DEFAULT_WEB_PORT
              : Number(input.port);
            if (!Number.isInteger(port) || port < 1 || port > 65535)
              throw new Error(desktopText("端口必须是 1 到 65535 的整数", "Port must be an integer between 1 and 65535"));
            const previous = listener;
            if (previous && previous.ip === ip && previous.port === port) return status();
            if (previous && previous.port !== port) {
              // A new port can bind beside the old listener; only close after the new one is ready.
              await startListener(ip, port);
              await previous.close();
              return status();
            }
            // Reusing the same port needs the previous socket released first; restore it if the new bind fails.
            await previous?.close();
            try {
              await startListener(ip, port);
            } catch (error) {
              if (previous) {
                try {
                  await startListener(previous.ip, previous.port);
                } catch {
                  listener = undefined;
                }
              }
              throw error;
            }
            return status();
          } finally {
            changingListener = false;
          }
        }
        case "shutdown": {
          await prepareStop(input);
          setTimeout(() => void close(), 50);
          return { stopping: true };
        }
      }
      if (
        action !== "command" ||
        !isViewCommand(input.commandName, input.input)
      )
        control.assert(id, version);
      switch (action) {
        case "artifacts.begin":
          return uploads.begin(input);
        case "artifacts.setDirectory":
          return activeArtifactLibrary().setDirectory(input);
        case "artifacts.remove":
          return activeArtifactLibrary().remove(input);
        case "artifacts.retain":
          return activeArtifactLibrary().retain(input);
        case "artifacts.discardRun":
          return activeArtifactLibrary().discardRun(input);
        case "artifacts.detachSession":
          return activeArtifactLibrary().detachSession(input);
        case "artifacts.finishSession":
          return activeArtifactLibrary().finishSession(input.id, input.remove);
        case "command": {
          const transport = await target();
          if (!isViewCommand(input.commandName, input.input))
            control.assert(id, version);
          return transport.command(input);
        }
        case "terminals.create":
          return terminals.create(input, () => control.assert(id, version));
        case "terminals.write":
          return terminals.write(input);
        case "terminals.resize":
          return terminals.resize(input);
        case "terminals.rebind":
          return terminals.rebind(input);
        case "terminals.dispose":
          return terminals.remove(input);
        case "terminals.recordingStart":
          return terminals.record("start", input);
        case "terminals.recordingStop":
          return terminals.record("stop", input);
        case "runtime.rollback":
          return factory.rollbackRuntime();
        case "runtime.prune":
          return factory.pruneRuntimes();
        case "runtime.artifact":
          pendingRuntimeArtifact.set(input);
          return;
        default:
          throw new Error(`Unknown Host operation: ${action}`);
      }
    };
  }).catch(async (error) => {
    await listener?.close();
    await terminals.close();
    await composition.shutdown();
    throw error;
  });
  const owner = options.desktopPid ? watchProcess(options.desktopPid) : undefined;
  const watch = owner ? setInterval(() => {
    if (listener) { owner.close(); clearInterval(watch); }
    else if (!promoting && !owner.alive()) void close();
  }, 1000).unref() : undefined;
  async function prepareStop(input?: { force?: boolean; update?: boolean }, onShutdownStarted?: () => void) {
    if (!input?.force && (factory.updateRestartBlocker() || composition.isBusy() || terminals.busy || changingListener || promoting))
      throw new Error(desktopText("任务、审批或终端仍在活动，请先完成，或显式使用 --force 停止。", "Tasks, approvals or terminals are active. Finish them or explicitly use --force."));
    stopping = true;
    try {
      if (input?.update) {
        if (composition.prepareUpdateRestart) await composition.prepareUpdateRestart(onShutdownStarted);
        else onShutdownStarted?.();
      }
    } catch (error) {
      stopping = false;
      throw error;
    }
  }
  function close(): Promise<void> {
    stopping = true;
    if (!closing && desktop) {
      try { desktop.publish({ kind: "host.stopping", instanceId }); }
      catch { /* The desktop may have already detached. */ }
    }
    clearInterval(watch);
    owner?.close();
    closing ??= (async () => {
      offRemoteEvents();
      await promoting?.catch(() => {});
      await listener?.close();
      await terminals.close();
      offOwner();
      await composition.shutdown();
      await channel.close();
    })();
    return closing;
  }
  return { status, close, prepareStop, confirmClose: () => composition.confirmClose?.() ?? Promise.resolve(true), scheduledPromptsCount: () => composition.scheduledPromptsCount?.() ?? 0 };
}
