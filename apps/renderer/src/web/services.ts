import type { BrowserWebClientTransport } from "@omp-studio/transport-web/browser";
import type { ClientEvent } from "@omp-studio/client-contract";
import type { RemoteApi } from "../../../desktop/src/remote/shared";
import type { HtmlPreviewHandle, HtmlPreviewOpenInput } from "../../../desktop/src/file-viewer-shared";
import type { WebDevice, WebStatus } from "../../../desktop/src/web/shared";
import type { ControlState } from "../../../desktop/src/web/control";
import type { SharedTerminal } from "../../../desktop/src/web/terminals";
import type {
  TerminalDataEvent,
  TerminalExitEvent,
} from "../../../desktop/src/terminal-shared";
import { activeLanguage } from "../i18n";
import { updateControlState } from "./controlState";
import { showBrowserNotification } from "./notifications";

export async function installBrowserServices(
  transport: BrowserWebClientTransport,
  connectionChanged: (connected: boolean) => void,
) {
  const request = <T>(path: string, body?: unknown): Promise<T> =>
    transport.request(
      `/api/web/${path}`,
      body === undefined ? "GET" : "POST",
      body,
    ) as Promise<T>;
  const listeners = new Set<(state: ControlState) => void>();
  const dataListeners = new Set<(event: TerminalDataEvent) => void>();
  const exitListeners = new Set<(event: TerminalExitEvent) => void>();
  const sessionListeners = new Set<(rows: SharedTerminal[]) => void>();
  const remoteEventListeners = new Set<
    (event: {
      id: string;
      generation: number;
      contextId?: string;
      event: ClientEvent;
    }) => void
  >();
  const remoteChangedListeners = new Set<() => void>();
  const remoteCall = <T>(action: string, input?: unknown): Promise<T> =>
    request<T>("remote", { action, input });
  let rows: SharedTerminal[] = [];
  let ready: () => void = () => {};
  const terminalsReady = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const state = await request<ControlState & { deviceId: string }>("control");
  updateControlState(state, state.deviceId);
  await request("language", { locale: activeLanguage() });
  globalThis.ompWebControlVersion = state.version;
  let socket: WebSocket;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let attempts = 0;
  const connect = () => {
    if (stopped) return;
    socket = new WebSocket(
      `${location.origin.replace(/^http/, "ws")}/api/web/events`,
    );
    const retry = () => {
      connectionChanged(false);
      globalThis.ompWebControlVersion = "";
      updateControlState({ version: "" });
      if (stopped || ++attempts > 8) return;
      reconnectTimer = setTimeout(
        () => {
          void transport.restoreSession().then(connect).catch(retry);
        },
        Math.min(1000 * 2 ** (attempts - 1), 15000),
      );
    };
    socket.onclose = retry;
    socket.onopen = () => {
      attempts = 0;
      void request<ControlState>("control")
        .then((control) => {
          globalThis.ompWebControlVersion = control.version;
          updateControlState(control, state.deviceId);
          listeners.forEach((listener) => listener(control));
          connectionChanged(true);
        })
        .catch(() => socket.close());
    };
    socket.onmessage = ({ data }) => {
      const event = JSON.parse(data);
      if (event.kind === "control.changed") {
        globalThis.ompWebControlVersion = event.control.version;
        updateControlState(event.control, state.deviceId);
        listeners.forEach((listener) => listener(event.control));
      }
      if (event.kind === "terminal.data") {
        const row = rows.find((row) => row.id === event.id);
        if (row) {
          row.output = (row.output + event.data).slice(-3 * 1024 * 1024);
          row.sequence = event.sequence;
        }
        dataListeners.forEach((listener) => listener(event));
      }
      if (event.kind === "terminal.exit") {
        const row = rows.find((row) => row.id === event.id);
        if (row) row.status = "ended";
        exitListeners.forEach((listener) => listener(event));
      }
      if (event.kind === "remote.event") {
        const value = {
          id: event.id,
          generation: event.generation,
          ...(event.contextId === undefined
            ? {}
            : { contextId: event.contextId }),
          event: event.event,
        };
        remoteEventListeners.forEach((listener) => listener(value));
      }
      if (event.kind === "remote.changed")
        remoteChangedListeners.forEach((listener) => listener());
      if (event.kind === "terminal.snapshot") {
        rows = event.rows;
        ready();
        sessionListeners.forEach((listener) => listener(rows));
      }
    };
  };
  connect();
  const subscribe = <T>(
    collection: Set<(event: T) => void>,
    listener: (event: T) => void,
  ) => {
    collection.add(listener);
    return () => {
      collection.delete(listener);
    };
  };
  globalThis.ompStudioWebAccess = {
    openHtmlPreview: (input: HtmlPreviewOpenInput) => request<HtmlPreviewHandle>("html-preview", input),
    releaseHtmlPreview: (id: string) => request<void>("html-preview-release", { id }),
    status: async () => {
      const control = await request<ControlState & { password?: boolean }>(
        "control",
      );
      return {
        origin: location.origin,
        ip: location.hostname,
        port: Number(location.port) || (location.protocol === "https:" ? 443 : 80),
        secure: location.protocol === "https:",
        devices: await request<WebDevice[]>("devices"),
        control,
        password: control.password === true,
        addresses: [],
        deviceId: state.deviceId,
      } as WebStatus;
    },
    takeControl: async () => {
      const control = await request<ControlState & { password?: boolean }>(
        "control",
        {},
      );
      globalThis.ompWebControlVersion = control.version;
      updateControlState(control, state.deviceId);
      return control;
    },
    setPassword: async () => {
      throw new Error(
        "Set the Web access password in the desktop app",
      );
    },
    pair: async () => {
      throw new Error("Generate pairing codes on the Host");
    },
    revoke: (id) => request("devices/revoke", { id }),
    rename: (id, name) => request("devices/rename", { id, name }),
    listen: async () => {
      throw new Error("Manage network access on the Host");
    },
    exportCertificate: async () => false,
    onControl: (listener) => subscribe(listeners, listener),
  };
  globalThis.ompStudioTerminal = {
    persistent: true,
    list: async () => {
      await terminalsReady;
      return rows.map((row) => ({ ...row }));
    },
    onSessions: (listener) => subscribe(sessionListeners, listener),
    create: (input) => request("terminals/create", input ?? {}),
    write: (id, data) => request("terminals/write", { id, data }),
    resize: (id, cols, rows) => request("terminals/resize", { id, cols, rows }),
    rebind: (input) => request("terminals/rebind", input),
    dispose: (id) => request("terminals/dispose", { id }),
    recordingStart: (input) => request("terminals/recordingStart", input),
    recordingStop: (id) => request("terminals/recordingStop", { id }),
    recordingStatus: (id) => request("terminals/recordingStatus", { id }),
    onData: (listener) => subscribe(dataListeners, listener),
    onExit: (listener) => subscribe(exitListeners, listener),
  };
  const remoteApi: RemoteApi = {
    wslDistributions: () => remoteCall("wsl.distributions"),
    ensureWsl: (distro) => remoteCall("wsl.ensure", { distro }),
    containers: () => remoteCall("containers"),
    ensureContainer: (id) => remoteCall("container.ensure", { id }),
    list: () => remoteCall("list"),
    save: (profile) => remoteCall("save", { profile }),
    remove: (id) => remoteCall("remove", { id }),
    connect: (id, credentials) =>
      remoteCall("connect", { id, credentials }),
    approveDeployment: (id) => remoteCall("approve", { id }),
    retryNetwork: (id) => remoteCall("retryNetwork", { id }),
    installRuntime: (id) => remoteCall("installRuntime", { id }),
    disconnect: (id) => remoteCall("disconnect", { id }),
    select: (id) => remoteCall("select", { id }),
    openContext: (id, scope) =>
      remoteCall("context.open", { id, scope }),
    closeContext: (id, contextId) =>
      remoteCall("context.close", { id, contextId }),
    bootstrap: (id, contextId) =>
      remoteCall("bootstrap", { id, contextId }),
    query: (id, request, contextId) =>
      remoteCall("query", { id, request, contextId }),
    command: async (id, request, contextId) => {
      const result = await remoteCall<
        | { ok: true; accepted: unknown }
        | { ok: false; error: { code: string; message: string } }
      >("command", { id, request, contextId });
      if (!result.ok) throw result.error;
      return result.accepted as never;
    },
    directories: (id, path) => remoteCall("directories", { id, path }),
    register: (id, path) => remoteCall("register", { id, path }),
    onEvent: (listener) => subscribe(remoteEventListeners, listener),
    onChanged: (listener) => {
      remoteChangedListeners.add(listener);
      return () => {
        remoteChangedListeners.delete(listener);
      };
    },
  };
  globalThis.ompStudioRemote = remoteApi;
  const browserChrome: Partial<NonNullable<typeof globalThis.ompStudioChrome>> =
    {
      setLanguage: async (locale) => {
        await request("language", { locale });
      },
      setConversationViewState: (value) => request("view", value),
      openUrl: async ({ url }: { url: string }) => {
        window.open(url, "_blank", "noopener,noreferrer");
      },
      beginMediaUpload: (input) => request("upload/begin", input),
      appendMediaUpload: (input) => {
        const bytes = new Uint8Array(input.bytes);
        let binary = "";
        for (const byte of bytes) binary += String.fromCharCode(byte);
        return request("upload/chunk", {
          uploadId: input.uploadId,
          sequence: input.sequence,
          data: btoa(binary),
        });
      },
      finishMediaUpload: (input) => request("upload/finish", input),
      abortMediaUpload: (input) => request("upload/abort", input),
      exportArtifact: async ({ artifactId }) => {
        const link = document.createElement("a");
        link.href = `/api/artifacts/${encodeURIComponent(artifactId)}`;
        link.download = artifactId;
        link.click();
        return { ok: true, cancelled: false };
      },
      notify: (payload) => showBrowserNotification(payload),
    };
  globalThis.ompStudioChrome = browserChrome as NonNullable<
    typeof globalThis.ompStudioChrome
  >;
  return {
    reconnect() {
      clearTimeout(reconnectTimer);
      attempts = 0;
      socket.onclose = null;
      socket.close();
      void transport
        .restoreSession()
        .then(connect)
        .catch(() => connectionChanged(false));
    },
    dispose() {
      stopped = true;
      clearTimeout(reconnectTimer);
      socket.onclose = null;
      socket.close();
    },
  };
}
