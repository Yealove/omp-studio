import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { WebSocket } from "ws";
import type { ClientEvent, ClientTransport } from "@omp-studio/client-contract";
import { startWebServer } from "../src/web/server.js";
import { HostControl } from "../src/web/control.js";
import { SharedTerminals } from "../src/web/terminals.js";
import type { WebRemoteBridge } from "../src/web/shared.js";
import type { RemoteServiceEvent } from "../src/remote/service.js";
import type { PtySpawner } from "../src/terminal-pty.js";
import type { WebPasswordGate } from "../src/web/password.js";

async function fixture(t: test.TestContext, password?: WebPasswordGate) {
  const directory = await mkdtemp(join(tmpdir(), "studio-web-remote-"));
  await writeFile(join(directory, "web.html"), "<!doctype html><title>Workbench</title>");
  const host = {
    bootstrap: async () => ({ contractVersion: 2 }),
    query: async () => ({ ok: true }),
    command: async () => ({ status: "accepted" }),
    subscribe: () => () => {},
    close: async () => {},
  } as unknown as ClientTransport;
  const control = new HostControl();
  const terminals = new SharedTerminals(async () => directory, {
    spawn: () => {
      throw new Error("No local terminal needed");
    },
  });
  const invocations: Array<{ action: string; input: unknown }> = [];
  const listeners = new Set<(event: RemoteServiceEvent) => void>();
  const remote: WebRemoteBridge = {
    async invoke(action, input) {
      invocations.push({ action, input });
      if (action === "list") return { profiles: [], statuses: [] };
      return undefined;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const server = await startWebServer({
    host,
    control,
    terminals,
    remote,
    ...(password ? { password } : {}),
    stateDirectory: directory,
    rendererDirectory: directory,
  });
  t.after(async () => {
    await server.close();
    await terminals.close();
    await rm(directory, { recursive: true, force: true });
  });
  server.adapter.rotatePairingCode();
  const paired = async (name: string) => {
    const response = await fetch(`${server.origin}/api/v1/pair`, {
      method: "POST",
      headers: { Origin: server.origin, "content-type": "application/json" },
      body: JSON.stringify({ code: server.adapter.pairingCode, name }),
    });
    assert.equal(response.status, 200);
    const { csrf } = (await response.json()) as { csrf: string };
    return {
      Cookie: response.headers.get("set-cookie")!.split(";")[0]!,
      "X-Studio-CSRF": csrf,
      Origin: server.origin,
      "content-type": "application/json",
    } as Record<string, string>;
  };
  const post = (headers: Record<string, string>, body: unknown) =>
    fetch(`${server.origin}/api/web/remote`, {
      method: "POST",
      headers: { ...headers, Origin: server.origin },
      body: JSON.stringify(body),
    });
  return { directory, server, control, paired, post, invocations, listeners };
}

test("web remote reads are available to viewers while writes need control", async (t) => {
  const f = await fixture(t);
  const viewer = await f.paired("Viewer");

  const read = await f.post(viewer, { action: "list" });
  assert.equal(read.status, 200);
  assert.deepEqual(await read.json(), { profiles: [], statuses: [] });
  assert.deepEqual(f.invocations.at(-1), { action: "list", input: undefined });

  const write = await f.post(viewer, { action: "connect", input: { id: "wsl-1" } });
  assert.equal(write.status, 409);
  assert.equal(f.invocations.some((call) => call.action === "connect"), false);

  const taken = (await (await fetch(`${f.server.origin}/api/web/control`, {
    method: "POST",
    headers: { ...viewer, Origin: f.server.origin },
    body: "{}",
  })).json()) as { version: string };
  const controlled = await f.post(
    { ...viewer, "X-Studio-Control": taken.version },
    { action: "connect", input: { id: "wsl-1" } },
  );
  assert.equal(controlled.status, 200);
  assert.equal(await controlled.json(), null);
  assert.deepEqual(f.invocations.at(-1), { action: "connect", input: { id: "wsl-1" } });
});

test("web remote events reach the browser event stream", async (t) => {
  const f = await fixture(t);
  const device = await f.paired("Phone");
  const socket = new WebSocket(
    `${f.server.origin.replace("http:", "ws:")}/api/web/events`,
    { headers: { Cookie: device.Cookie!, Origin: f.server.origin } },
  );
  t.after(() => socket.terminate());
  await once(socket, "open");
  const received: Array<Record<string, unknown>> = [];
  const waiters: Array<(value: Record<string, unknown>) => void> = [];
  socket.on("message", (data) => {
    const value = JSON.parse(String(data)) as Record<string, unknown>;
    received.push(value);
    for (const waiter of [...waiters]) waiter(value);
  });
  const waitFor = (predicate: (value: Record<string, unknown>) => boolean) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const found = received.find(predicate);
      if (found) {
        resolve(found);
        return;
      }
      const waiter = (value: Record<string, unknown>) => {
        if (!predicate(value)) return;
        waiters.splice(waiters.indexOf(waiter), 1);
        resolve(value);
      };
      waiters.push(waiter);
    });
  const deliver = (event: RemoteServiceEvent) => {
    f.listeners.forEach((listener) => listener(event));
  };
  deliver({ kind: "changed" });
  await waitFor((value) => value.kind === "remote.changed");
  deliver({
    kind: "event",
    id: "wsl-1",
    generation: 2,
    contextId: "ctx-1",
    event: {
      kind: "state.changed",
      authorityEpoch: 1,
      stateVersion: 1,
      cursor: "1",
      occurredAt: "2026-01-01T00:00:00.000Z",
    } as unknown as ClientEvent,
  });
  const event = await waitFor((value) => value.kind === "remote.event");
  assert.equal(event.id, "wsl-1");
  assert.equal(event.generation, 2);
  assert.equal(event.contextId, "ctx-1");
});

test("shared terminals route forwarded desktop sessions and keep their owner", async (t) => {
  const calls: Array<{ op: string; owner?: string; request?: unknown }> = [];
  const forwarded = {
    create: async (owner: string, request: unknown) => {
      calls.push({ op: "create", owner, request });
      return { id: "remote-1", name: "WSL", cwd: "/workspace" };
    },
    write: async (owner: string, request: unknown) => {
      calls.push({ op: "write", owner, request });
    },
    resize: async (owner: string, request: unknown) => {
      calls.push({ op: "resize", owner, request });
    },
    dispose: async (owner: string, request: unknown) => {
      calls.push({ op: "dispose", owner, request });
    },
    disposeAll: async () => {
      calls.push({ op: "disposeAll" });
    },
  };
  const terminals = new SharedTerminals(
    async () => "/",
    {
      spawn: () => {
        throw new Error("Local PTY must not be used");
      },
    } as unknown as PtySpawner,
    forwarded,
  );
  const events: Array<{ kind: string; id?: string; sequence?: number }> = [];
  terminals.subscribe((event) => events.push(event));
  const info = await terminals.create(
    {
      cols: 80,
      rows: 24,
      targetId: "wsl-1",
      workspaceId: "w1",
    },
    undefined,
    "device-a",
  );
  assert.equal(info.id, "remote-1");
  assert.deepEqual(calls.at(-1), {
    op: "create",
    owner: "device-a",
    request: {
      cols: 80,
      rows: 24,
      targetId: "wsl-1",
      workspaceId: "w1",
    },
  });
  terminals.remoteEvent({
    owner: "device-a",
    event: { kind: "data", id: "remote-1", data: "hello" },
  });
  assert.deepEqual(events.at(-1), {
    kind: "terminal.data",
    id: "remote-1",
    data: "hello",
    sequence: 1,
  });
  terminals.write({ id: "remote-1", data: "x" }, "device-a");
  assert.deepEqual(calls.at(-1), {
    op: "write",
    owner: "device-a",
    request: { id: "remote-1", data: "x" },
  });
  assert.throws(() =>
    terminals.write({ id: "remote-1", data: "x" }, "device-b"),
  );
  terminals.remoteEvent({
    owner: "device-a",
    event: { kind: "exit", id: "remote-1" },
  });
  assert.equal(events.at(-1)?.kind, "terminal.exit");
  terminals.remove({ id: "remote-1" }, "device-a");
  assert.deepEqual(calls.at(-1), {
    op: "dispose",
    owner: "device-a",
    request: { id: "remote-1" },
  });
  await terminals.close();
  assert.equal(calls.at(-1)?.op, "disposeAll");
});

test("web host accepts password sign-in and reports it to the client", async (t) => {
  const f = await fixture(t, {
    configured: true,
    verify: async (value) => value === "correct horse",
  });
  const origin = f.server.origin;
  const post = (body: unknown) =>
    fetch(`${origin}/api/v1/login`, {
      method: "POST",
      headers: { Origin: origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  assert.equal((await post({ password: "wrong" })).status, 401);
  const login = await post({ password: "correct horse", name: "Phone" });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const session = await fetch(`${origin}/api/v1/session`, {
    headers: { Origin: origin, Cookie: cookie },
  });
  assert.equal(session.status, 200);
  const control = await fetch(`${origin}/api/web/control`, {
    headers: { Origin: origin, Cookie: cookie },
  });
  assert.equal(control.status, 200);
  assert.equal(((await control.json()) as { password?: boolean }).password, true);
});
