import {
  TerminalSessionManager,
  createNodePtySpawner,
  type PtySpawner,
} from "../terminal-pty.js";
import {
  parseCreateInput,
  parseWriteInput,
  parseResizeInput,
  parseDisposeInput,
} from "../terminal-shared.js";
import { TerminalIpcError, type TerminalRebindInput, type TerminalSessionInfo } from "../terminal-shared.js";
import { TerminalRecordingManager } from "../terminal-recording.js";
import { activeArtifactLibrary } from "../artifact-library.js";
import { parseRecordingInput } from "../terminal-shared.js";
import { desktopText } from "../desktop-language-shared.js";

export interface SharedTerminal extends TerminalSessionInfo {
  sessionId?: string;
  workspaceId?: string;
  status: "running" | "ended";
  output: string;
  sequence: number;
  truncated: boolean;
}
export type SharedTerminalEvent =
  | { kind: "terminal.data"; id: string; data: string; sequence: number }
  | { kind: "terminal.exit"; id: string }
  | { kind: "terminal.changed" };

/** Desktop-owned terminals for remote targets, forwarded over the Host bridge. */
export interface SharedRemoteTerminals {
  create(owner: string, request: unknown): Promise<TerminalSessionInfo>;
  write(owner: string, request: unknown): Promise<unknown>;
  resize(owner: string, request: unknown): Promise<unknown>;
  dispose(owner: string, request: unknown): Promise<unknown>;
  disposeAll(): Promise<unknown>;
}

export type ForwardedTerminalEvent = {
  owner: string;
  event:
    | { kind: "data"; id: string; data: string }
    | { kind: "exit"; id: string };
};

/** The Host owns PTYs. A client disconnect only releases its subscription. */
export class SharedTerminals {
  readonly #recordings = new TerminalRecordingManager(activeArtifactLibrary);
  readonly #manager: TerminalSessionManager;
  readonly #terminals = new Map<string, SharedTerminal>();
  readonly #listeners = new Set<(event: SharedTerminalEvent) => void>();
  /** Remote rows are owned by the desktop; ids are prefixed so they cannot
   * collide with local PTY ids. */
  readonly #remote = new Map<string, { owner: string; remoteId: string }>();
  constructor(
    readonly workspacePath: (id: string) => Promise<string>,
    spawner: PtySpawner = createNodePtySpawner(true),
    readonly forwarded?: SharedRemoteTerminals,
  ) {
    this.#manager = new TerminalSessionManager({
      spawner,
      recording: this.#recordings,
    });
  }
  list(): SharedTerminal[] {
    return [...this.#terminals.values()].map((row) => ({ ...row }));
  }
  subscribe(listener: (event: SharedTerminalEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
  private publish(event: SharedTerminalEvent): void {
    for (const listener of this.#listeners) listener(event);
  }

  async create(
    raw: unknown,
    assertControl?: () => void,
    owner?: string,
  ): Promise<TerminalSessionInfo> {
    const input = parseCreateInput(raw);
    if (input.targetId) {
      if (!this.forwarded || !owner)
        throw new Error(
          desktopText(
            "远程终端需要桌面端运行",
            "Remote terminals require the desktop app",
          ),
        );
      assertControl?.();
      const info = await this.forwarded.create(owner, raw);
      const id = info.id;
      this.#remote.set(id, { owner, remoteId: id });
      this.#terminals.set(id, {
        ...info,
        id,
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        status: "running",
        output: "",
        sequence: 0,
        truncated: false,
      });
      this.publish({ kind: "terminal.changed" });
      return { ...info, id };
    }
    const cwd = input.workspaceId
      ? await this.workspacePath(input.workspaceId)
      : undefined;
    assertControl?.();
    const info = this.#manager.create(
      0,
      { ...input, flowControl: false },
      {
        onData: (event) => {
          const row = this.#terminals.get(event.id);
          if (!row) return;
          row.output += event.data;
          if (row.output.length > 3 * 1024 * 1024) {
            row.output = row.output.slice(-3 * 1024 * 1024);
            row.truncated = true;
          }
          row.sequence++;
          this.publish({
            kind: "terminal.data",
            id: event.id,
            data: event.data,
            sequence: row.sequence,
          });
        },
        onExit: ({ id }) => {
          const row = this.#terminals.get(id);
          if (row) row.status = "ended";
          this.publish({ kind: "terminal.exit", id });
        },
      },
      cwd,
    );
    this.#terminals.set(info.id, {
      ...info,
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      status: "running",
      output: "",
      sequence: 0,
      truncated: false,
    });
    this.publish({ kind: "terminal.changed" });
    return info;
  }
  write(raw: unknown, owner?: string): void {
    const { id, data } = parseWriteInput(raw);
    const forwarded = this.#remote.get(id);
    if (forwarded) {
      if (forwarded.owner !== owner)
        throw new TerminalIpcError(
          desktopText("此终端属于另一台设备", "This terminal belongs to another device"),
        );
      void this.forwarded!
        .write(forwarded.owner, {
          id: forwarded.remoteId,
          data,
        })
        .catch(() => {});
      return;
    }
    this.#manager.write(0, id, data);
  }
  resize(raw: unknown, owner?: string): void {
    const { id, cols, rows } = parseResizeInput(raw);
    const forwarded = this.#remote.get(id);
    if (forwarded) {
      if (forwarded.owner !== owner)
        throw new TerminalIpcError(
          desktopText("此终端属于另一台设备", "This terminal belongs to another device"),
        );
      void this.forwarded!
        .resize(forwarded.owner, {
          id: forwarded.remoteId,
          cols,
          rows,
        })
        .catch(() => {});
      return;
    }
    this.#manager.resize(0, id, cols, rows);
  }
  rebind(raw: unknown, owner?: string): void {
    const input = raw as TerminalRebindInput;
    if (!input || !Array.isArray(input.ids) || (input.sessionId !== undefined && (typeof input.sessionId !== "string" || !input.sessionId))) {
      throw new TerminalIpcError(desktopText("终端会话归属参数无效", "Invalid terminal conversation scope"));
    }
    const rows = input.ids.map(id => {
      const row = this.#terminals.get(parseDisposeInput({ id }).id);
      if (!row) throw new TerminalIpcError(desktopText("终端已关闭", "Terminal has closed"));
      const forwarded = this.#remote.get(row.id);
      if (forwarded && forwarded.owner !== owner)
        throw new TerminalIpcError(
          desktopText("此终端属于另一台设备", "This terminal belongs to another device"),
        );
      return row;
    });
    for (const row of rows) {
      if (input.sessionId === undefined) delete row.sessionId;
      else row.sessionId = input.sessionId;
    }
    if (rows.length) this.publish({ kind: "terminal.changed" });
  }
  remove(raw: unknown, owner?: string): void {
    const { id } = parseDisposeInput(raw);
    const forwarded = this.#remote.get(id);
    if (forwarded) {
      if (forwarded.owner !== owner)
        throw new TerminalIpcError(
          desktopText("此终端属于另一台设备", "This terminal belongs to another device"),
        );
      this.#remote.delete(id);
      this.#terminals.delete(id);
      void this.forwarded!
        .dispose(forwarded.owner, { id: forwarded.remoteId })
        .catch(() => {});
      this.publish({ kind: "terminal.changed" });
      return;
    }
    this.#manager.dispose(0, id);
    this.#terminals.delete(id);
    this.publish({ kind: "terminal.changed" });
  }
  /** Route a desktop-owned terminal event into the shared row/event model. */
  remoteEvent(event: ForwardedTerminalEvent): void {
    const id = event.event.id;
    const forwarded = this.#remote.get(id);
    if (!forwarded || forwarded.owner !== event.owner) return;
    const row = this.#terminals.get(id);
    if (!row) return;
    if (event.event.kind === "data") {
      row.output += event.event.data;
      if (row.output.length > 3 * 1024 * 1024) {
        row.output = row.output.slice(-3 * 1024 * 1024);
        row.truncated = true;
      }
      row.sequence++;
      this.publish({
        kind: "terminal.data",
        id,
        data: event.event.data,
        sequence: row.sequence,
      });
      return;
    }
    row.status = "ended";
    this.publish({ kind: "terminal.exit", id });
  }
  get busy(): boolean {
    return [...this.#terminals.values()].some(
      (row) => row.status === "running",
    );
  }
  record(action: "start" | "stop" | "status", raw: unknown) {
    const input =
      action === "start" ? parseRecordingInput(raw) : parseDisposeInput(raw);
    if (this.#remote.has(input.id))
      throw new TerminalIpcError(
        desktopText("远程终端不支持录制", "Remote terminal recording is not supported"),
      );
    this.#manager.flushOutput(0, input.id);
    if (action === "start")
      return this.#recordings.start(
        0,
        input,
        this.#manager.recordingTarget(0, input.id),
      );
    if (action === "stop") return this.#recordings.stop(0, input.id);
    return this.#recordings.status(0, input.id);
  }
  async close(): Promise<void> {
    this.#manager.disposeAll();
    this.#listeners.clear();
    await this.#recordings.dispose();
    // Best effort: never let a stalled desktop peer hold the Host shutdown open.
    void this.forwarded?.disposeAll().catch(() => {});
    this.#remote.clear();
  }
}
