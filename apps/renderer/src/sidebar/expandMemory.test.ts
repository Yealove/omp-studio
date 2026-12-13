import { afterEach, describe, expect, it } from "vitest";
import { CHAT_WORKSPACE_ID } from "@omp-studio/client-contract";

import {
  __resetExpandMemoryForTests,
  readExplorerExpansion,
  readExpandedProjects,
  SidebarProjectList,
  writeExplorerExpansion,
  writeExpandedProjects,
} from "./expandMemory";

afterEach(() => {
  __resetExpandMemoryForTests();
});

describe("readExpandedProjects", () => {
  it("reports no memory before anything was written", () => {
    expect(readExpandedProjects("local")).toEqual({ restored: false });
  });

  it("round-trips the same workspace id on different targets", () => {
    writeExpandedProjects(new Set(["local:ws-a", "ssh-1:ws-a", "wsl:ubuntu:ws-a"]));
    const memory = readExpandedProjects();
    expect(memory.restored).toBe(true);
    if (memory.restored) {
      expect([...memory.ids].sort()).toEqual(["local:ws-a", "ssh-1:ws-a", "wsl:ubuntu:ws-a"]);
    }
  });

  it("round-trips expanded project ids per execution target", () => {
    writeExpandedProjects("local", new Set(["ws-a", "ws-b"]));
    writeExpandedProjects("ssh-1", new Set(["remote-ws"]));
    const local = readExpandedProjects("local");
    const remote = readExpandedProjects("ssh-1");
    expect(local.restored && [...local.ids].sort()).toEqual(["ws-a", "ws-b"]);
    expect(remote.restored && [...remote.ids]).toEqual(["remote-ws"]);
    // 一个环境的记忆不隐藏另一个环境已写过的（可能为空的）桶。
    expect(readExpandedProjects("ssh-2")).toEqual({ restored: true, ids: new Set() });
  });

  it("opens Chat when upgrading an older sidebar and remembers when the user collapses it", () => {
    localStorage.setItem("omp.sidebar.expandedProjects", JSON.stringify({ expandedProjects: ["ws-a"] }));
    expect(readExpandedProjects()).toEqual({ restored: true, ids: new Set(["local:ws-a", CHAT_WORKSPACE_ID]) });
    writeExpandedProjects(new Set(["local:ws-a"]));
    expect(readExpandedProjects()).toEqual({ restored: true, ids: new Set(["local:ws-a"]) });
  });

  it("restores old bare ids as local and preserves remote expansion when collapsing one row", () => {
    localStorage.setItem("omp.sidebar.expandedProjects", JSON.stringify({ expandedProjects: ["ws-a", "ssh-1:ws-a"] }));
    const sidebar = new SidebarProjectList();
    sidebar.expandInitially("local:ws-active");
    expect(sidebar.snapshot().expanded).toEqual(new Set(["local:ws-a", "ssh-1:ws-a", CHAT_WORKSPACE_ID]));
    sidebar.toggle("local:ws-a");
    expect(new SidebarProjectList().snapshot().expanded).toEqual(new Set(["ssh-1:ws-a", CHAT_WORKSPACE_ID]));
  });

  it("keeps a collapsed first-run project closed and isolates preview expansion", () => {
    const sidebar = new SidebarProjectList();
    sidebar.expandInitially("local:ws-a");
    sidebar.toggle("local:ws-a");
    sidebar.expandInitially("ssh-1:ws-a");
    new SidebarProjectList("demo", { persist: false }).toggle("ws-a");
    expect(readExpandedProjects()).toEqual({ restored: true, ids: new Set([CHAT_WORKSPACE_ID]) });
  });

  it("treats an empty written set as valid memory (all collapsed)", () => {
    writeExpandedProjects("local", new Set());
    expect(readExpandedProjects("local")).toEqual({ restored: true, ids: new Set() });
  });

  it("migrates the older per-target buckets into unified keys", () => {
    localStorage.setItem("omp.sidebar.expandedProjects.v1", JSON.stringify({ local: ["ws-a"], "ssh-1": ["remote-ws"] }));
    expect(readExpandedProjects("local")).toEqual({ restored: true, ids: new Set(["ws-a", CHAT_WORKSPACE_ID]) });
    expect(readExpandedProjects("ssh-1")).toEqual({ restored: true, ids: new Set(["remote-ws"]) });
    expect(readExpandedProjects()).toEqual({ restored: true, ids: new Set(["local:ws-a", "ssh-1:remote-ws", CHAT_WORKSPACE_ID]) });
  });

  it("falls back to no memory on corrupt payloads", () => {
    localStorage.setItem("omp.sidebar.expandedProjects.v1", "{not json");
    expect(readExpandedProjects("local")).toEqual({ restored: false });
    localStorage.setItem("omp.sidebar.expandedProjects", JSON.stringify({ expandedProjects: [42, "ok"] }));
    expect(readExpandedProjects("local")).toEqual({ restored: false });
  });
});

describe("SidebarProjectList", () => {
  it("shares one remembered expansion set per target and persists user toggles", () => {
    const first = new SidebarProjectList("local");
    expect(first.snapshot().remembered).toBe(false);
    first.setExpanded(() => new Set(["ws-a"]));
    expect(first.snapshot().remembered).toBe(true);

    const reopened = new SidebarProjectList("local");
    expect(reopened.memory).toEqual({ restored: true, ids: new Set(["ws-a"]) });
    expect(reopened.snapshot().expanded).toEqual(new Set(["ws-a"]));
    expect(new SidebarProjectList("ssh-1").memory).toEqual({ restored: true, ids: new Set() });
  });

  it("opens Chat on a first run and expands the active project only once", () => {
    const list = new SidebarProjectList();
    expect(list.snapshot().expanded).toEqual(new Set([CHAT_WORKSPACE_ID]));
    list.expandInitially("local:ws-a");
    expect(list.snapshot().expanded).toEqual(new Set([CHAT_WORKSPACE_ID, "local:ws-a"]));
    list.expandInitially("local:ws-b");
    expect(list.snapshot().expanded).toEqual(new Set([CHAT_WORKSPACE_ID, "local:ws-a"]));
    list.setLimit("local:ws-a", 20);
    expect(list.snapshot().limits["local:ws-a"]).toBe(20);
  });

  it("does not write preview fixture expansion", () => {
    const preview = new SidebarProjectList("preview", { persist: false });
    preview.setExpanded(() => new Set(["preview-project"]));
    expect(readExpandedProjects("preview")).toEqual({ restored: false });
  });
});

describe("readExplorerExpansion / writeExplorerExpansion", () => {
  it("round-trips paths per workspace without cross-talk", () => {
    writeExplorerExpansion("ws-a", new Set(["src", "src/app"]));
    writeExplorerExpansion("ws-b", new Set(["docs"]));
    expect(readExplorerExpansion("ws-a")).toEqual(new Set(["src", "src/app"]));
    expect(readExplorerExpansion("ws-b")).toEqual(new Set(["docs"]));
    expect(readExplorerExpansion("ws-c")).toEqual(new Set());
  });

  it("deletes the workspace entry when the expansion becomes empty", () => {
    writeExplorerExpansion("ws-a", new Set(["src"]));
    writeExplorerExpansion("ws-a", new Set());
    expect(readExplorerExpansion("ws-a")).toEqual(new Set());
  });

  it("ignores corrupt stored payloads", () => {
    localStorage.setItem("omp.sidebar.explorerExpansion", "{not json");
    expect(readExplorerExpansion("ws-a")).toEqual(new Set());
    localStorage.setItem("omp.sidebar.explorerExpansion", JSON.stringify({ "ws-a": "not-an-array" }));
    expect(readExplorerExpansion("ws-a")).toEqual(new Set());
  });
});
