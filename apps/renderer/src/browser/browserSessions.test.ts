import { expect, it } from "vitest";
import { BrowserSession, type BrowserBackend } from "./browserSessions";

const backend = (read: BrowserBackend["read"], execute: BrowserBackend["execute"] = async () => { throw new Error("unused"); }): BrowserBackend => ({
  native: true, read, execute, subscribe: () => () => {},
});

it("surfaces the Host message instead of [object Object] for a plain transport rejection", async () => {
  const session = new BrowserSession("plain-error", backend(async () => { throw { code: "UNAVAILABLE", message: "Chrome is not installed in this container" }; }));
  await session.read();
  expect(session.getSnapshot().error).toBe("Chrome is not installed in this container");
  expect(session.getSnapshot().readFailed).toBe(true);
});

it("does not replace displayed pages with a failed background inventory refresh", async () => {
  const snapshot = { sessionId: "keep-pages", pages: [], activePageId: null, spaces: [], control: "agent" as const, connection: "connected" as const, settings: { maxTabs: 16, downloadDirectory: "", askDownloadLocation: false }, downloads: [], permissions: [] };
  let fail = false;
  const session = new BrowserSession("keep-pages", backend(async () => {
    if (fail) throw { code: "INTERNAL_ERROR", message: "Runtime command failed" };
    return snapshot;
  }));
  await session.read();
  fail = true;
  await session.read();
  expect(session.getSnapshot().state).toBe(snapshot);
  expect(session.getSnapshot().error).toBe("");
  expect(session.getSnapshot().readFailed).toBe(true);
});

it("keeps the Host message when an open command is rejected", async () => {
  const session = new BrowserSession("create-error", backend(
    async () => ({ sessionId: "create-error", pages: [], activePageId: null, spaces: [], control: "agent", connection: "connected", settings: { maxTabs: 16, downloadDirectory: "", askDownloadLocation: false }, downloads: [], permissions: [] }),
    async () => { throw { code: "COMMAND_BLOCKED", message: "Open an HTTP(S) URL without embedded credentials." }; },
  ));
  await expect(session.create("https://user:secret@example.test")).resolves.toBeNull();
  expect(session.getSnapshot().error).toBe("Open an HTTP(S) URL without embedded credentials.");
});
