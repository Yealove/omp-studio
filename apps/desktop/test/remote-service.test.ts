import test from "node:test";
import assert from "node:assert/strict";
import type { ClientContextScope, ClientTransport, WorkspaceId } from "@omp-studio/client-contract";
import { createRemoteService, type RemoteServiceEvent } from "../src/remote/service.js";
import type { LiveRemote, RemoteConnectionManager } from "../src/remote/manager.js";
import type { RemoteTerminalManager } from "../src/remote/terminal.js";
import type { TerminalSessionListeners } from "../src/terminal-pty.js";
import { RemoteOperationError } from "../src/remote/wire.js";

const context = { workspaceId: "w1" as WorkspaceId } satisfies ClientContextScope;

function fixture() {
  let generation = 1;
  let profiles: unknown[] = [];
  let statuses: unknown[] = [];
  let command: (request: unknown) => Promise<unknown> = async () => ({ accepted: true });
  let connect: (id: string, credentials: unknown, signal: AbortSignal) => Promise<void> = async () => {};
  const events = new Set<(event: { id: string; generation: number; event: unknown }) => void>();
  const changed = new Set<() => void>();
  const contextListeners = new Set<(event: unknown) => void>();
  const transport = {
    bootstrap: async () => ({ contractVersion: 2 }),
    query: async (request: unknown) => ({ ok: true, request }),
    command: (request: unknown) => command(request),
    subscribe: (_scope: unknown, listener: (event: unknown) => void) => {
      contextListeners.add(listener);
      return () => contextListeners.delete(listener);
    },
    openContext: async () => transport,
    close: async () => {},
  } as unknown as ClientTransport & { contextListeners: typeof contextListeners };
  const remote = {
    generation,
    transport,
  } as unknown as LiveRemote;
  const manager = {
    get: () => remote,
    profile: () => ({ id: "wsl-1", name: "Ubuntu" }),
    list: async () => ({ profiles, statuses }),
    connect: async (id: string, credentials: unknown, signal: AbortSignal) => {
      await connect(id, credentials, signal);
      remote.generation = ++generation;
    },
    disconnect: async () => {},
    cancelPending: async () => {},
    assertWritable: () => {},
    save: async (profile: unknown) => profile,
    remove: async () => {},
    approveDeployment: async () => {},
    select: async () => {},
    rememberDirectory: async () => {},
    listContainers: async () => ({ available: true, containers: [] }),
    ensureWsl: async (distro: string) => ({ id: `wsl-${distro}` }),
    ensureContainer: async () => ({ id: "container-1" }),
    onEvent: (listener: (event: { id: string; generation: number; event: unknown }) => void) => {
      events.add(listener);
      return () => events.delete(listener);
    },
    onChanged: (listener: () => void) => {
      changed.add(listener);
      return () => changed.delete(listener);
    },
  } as unknown as RemoteConnectionManager;
  const terminals = {
    windows: [] as number[],
    writes: [] as Array<{ windowId: number; id: string; data: string }>,
    listeners: undefined as TerminalSessionListeners | undefined,
    create: async (
      windowId: number,
      _targetId: string,
      _workspaceId: string,
      _size: unknown,
      listeners: TerminalSessionListeners,
    ) => {
      terminals.windows.push(windowId);
      terminals.listeners = listeners;
      return { id: "remote-1", name: "WSL", cwd: "/workspace" };
    },
    write: (windowId: number, id: string, data: string) => {
      terminals.writes.push({ windowId, id, data });
    },
    resize: () => {},
    dispose: () => {},
    disposeWindow: (windowId: number) => {
      terminals.windows = terminals.windows.filter((value) => value !== windowId);
    },
  } as unknown as RemoteTerminalManager & {
    windows: number[];
    writes: Array<{ windowId: number; id: string; data: string }>;
    listeners: TerminalSessionListeners | undefined;
  };
  const service = createRemoteService({
    manager,
    terminals,
    installRuntime: async () => ({ installed: true }),
  });
  const seen: RemoteServiceEvent[] = [];
  service.subscribe((event) => seen.push(event));
  return {
    service,
    seen,
    manager: { setProfiles: (value: unknown[]) => (profiles = value), setStatuses: (value: unknown[]) => (statuses = value) },
    setCommand: (value: (request: unknown) => Promise<unknown>) => (command = value),
    setConnect: (value: (id: string, credentials: unknown, signal: AbortSignal) => Promise<void>) => (connect = value),
    emit: (event: { id: string; generation: number; event: unknown }) => events.forEach((listener) => listener(event)),
    changed: () => changed.forEach((listener) => listener()),
    contextListeners,
    terminals,
    transport,
  };
}

test("remote service exposes inventory and container/WSL discovery", async () => {
  const f = fixture();
  f.manager.setProfiles([{ id: "wsl-1" }]);
  assert.deepEqual(await f.service.invoke("list"), { profiles: [{ id: "wsl-1" }], statuses: [] });
  assert.deepEqual(await f.service.invoke("containers"), { available: true, containers: [] });
  assert.deepEqual(await f.service.invoke("wsl.ensure", { distro: "Ubuntu" }), { id: "wsl-Ubuntu" });
});

test("remote service forwards contexts and command outcomes", async () => {
  const f = fixture();
  const contextId = (await f.service.invoke("context.open", { id: "wsl-1", scope: context })) as string;
  assert.ok(contextId);
  f.contextListeners.forEach((listener) => listener({ kind: "state.changed" }));
  const forwarded = f.seen.at(-1);
  assert.equal(forwarded?.kind, "event");
  if (forwarded?.kind !== "event") throw new Error("expected a forwarded event");
  assert.equal(forwarded.contextId, contextId);

  f.setCommand(async () => {
    throw new RemoteOperationError("network down");
  });
  const failed = (await f.service.invoke("command", {
    id: "wsl-1",
    request: {
      commandName: "session.send",
      input: {},
      idempotencyKey: "command-1",
      requestId: "request-1",
    },
    contextId,
  })) as {
    ok: boolean;
    error?: { code: string };
  };
  assert.equal(failed.ok, false);
  assert.equal(failed.error?.code, "UNAVAILABLE");

  f.setCommand(async () => ({ accepted: true }));
  const accepted = (await f.service.invoke("command", {
    id: "wsl-1",
    request: {
      commandName: "session.send",
      input: {},
      idempotencyKey: "command-2",
      requestId: "request-2",
    },
  })) as {
    ok: boolean;
    accepted?: unknown;
  };
  assert.deepEqual(accepted, { ok: true, accepted: { accepted: true } });
  await f.service.invoke("context.close", { id: "wsl-1", contextId });
});

test("remote service clears credentials and reports connect cancellation", async () => {
  const f = fixture();
  f.setConnect(async (_id, _credentials, signal) => {
    if (!signal.aborted) return;
    throw new Error("cancelled");
  });
  const credentials = { password: "test-only" };
  await f.service.invoke("connect", { id: "wsl-1", credentials });
  assert.equal(credentials.password, "");

  let signal!: AbortSignal;
  f.setConnect(async (_id, _credentials, value) => {
    signal = value;
    await new Promise((_resolve, reject) =>
      value.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }),
    );
  });
  const pending = f.service.invoke("connect", { id: "wsl-1" });
  await new Promise((resolve) => setImmediate(resolve));
  await f.service.cancelPending();
  await assert.rejects(pending, /cancelled/i);
  assert.equal(signal.aborted, true);
});

test("remote service forwards web-owned terminals and disposes them", async () => {
  const f = fixture();
  const info = (await f.service.invoke("terminal.create", {
    owner: "device-a",
    request: { targetId: "wsl-1", workspaceId: "w1", cols: 80, rows: 24 },
  })) as { id: string };
  assert.equal(info.id, "remote-1");
  f.terminals.listeners?.onData({ id: "remote-1", data: "hello" });
  assert.deepEqual(f.seen.at(-1), {
    kind: "terminal",
    owner: "device-a",
    event: { kind: "data", id: "remote-1", data: "hello" },
  });
  await f.service.invoke("terminal.write", {
    owner: "device-a",
    request: { id: "remote-1", data: "ls\n" },
  });
  assert.deepEqual(f.terminals.writes.at(-1)?.data, "ls\n");
  const windowId = f.terminals.windows.at(-1)!;
  await f.service.invoke("terminal.create", {
    owner: "device-a",
    request: { targetId: "wsl-1", workspaceId: "w1", cols: 80, rows: 24 },
  });
  assert.equal(f.terminals.windows.at(-1), windowId);
  await f.service.invoke("terminal.create", {
    owner: "device-b",
    request: { targetId: "wsl-1", workspaceId: "w1", cols: 80, rows: 24 },
  });
  assert.notEqual(f.terminals.windows.at(-1), windowId);
  await f.service.invoke("terminal.disposeAll");
  assert.deepEqual(f.terminals.windows, []);
  assert.ok(f.seen.some((event) => event.kind === "terminal"));
});
