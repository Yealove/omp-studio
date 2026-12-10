import { afterEach, describe, expect, it } from "vitest";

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

  it("round-trips expanded project ids per execution target", () => {
    writeExpandedProjects("local", new Set(["ws-a", "ws-b"]));
    writeExpandedProjects("ssh-1", new Set(["remote-ws"]));
    const local = readExpandedProjects("local");
    const remote = readExpandedProjects("ssh-1");
    expect(local.restored && [...local.ids].sort()).toEqual(["ws-a", "ws-b"]);
    expect(remote.restored && [...remote.ids]).toEqual(["remote-ws"]);
    expect(readExpandedProjects("ssh-2")).toEqual({ restored: false });
  });

  it("treats an empty written set as valid memory (all collapsed)", () => {
    writeExpandedProjects("local", new Set());
    expect(readExpandedProjects("local")).toEqual({ restored: true, ids: new Set() });
  });

  it("migrates the legacy global set into the local target only", () => {
    localStorage.setItem("omp.sidebar.expandedProjects", JSON.stringify({ expandedProjects: ["ws-a"] }));
    expect(readExpandedProjects("local")).toEqual({ restored: true, ids: new Set(["ws-a"]) });
    expect(readExpandedProjects("ssh-1")).toEqual({ restored: false });
    expect(JSON.parse(localStorage.getItem("omp.sidebar.expandedProjects.v1")!)).toEqual({ local: ["ws-a"] });
  });

  it("falls back to no memory on corrupt payloads", () => {
    localStorage.setItem("omp.sidebar.expandedProjects.v1", "{not json");
    expect(readExpandedProjects("local")).toEqual({ restored: false });
    localStorage.setItem("omp.sidebar.expandedProjects.v1", JSON.stringify({ local: [42, "ok"] }));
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
    expect(new SidebarProjectList("ssh-1").memory).toEqual({ restored: false });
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
