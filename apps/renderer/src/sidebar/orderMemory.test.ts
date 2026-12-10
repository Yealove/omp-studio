import { afterEach, describe, expect, it } from "vitest";
import type { WorkspaceListReadModel, WorkspaceRecord } from "@omp-studio/client-contract";

import {
  __resetOrderMemoryForTests,
  applyStoredOrder,
  environmentOrderStore,
  moveVisibleId,
  projectOrderStore,
  SIDEBAR_ENVIRONMENT_DRAG_TYPE,
  SIDEBAR_PROJECT_DRAG_TYPE,
  splitEnvironmentOrder,
} from "./orderMemory";
import { sidebarProjectOrder } from "./projectOrder";

afterEach(() => {
  __resetOrderMemoryForTests();
});

describe("applyStoredOrder", () => {
  it("follows arranged ids and keeps unknown items in their input order", () => {
    const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(applyStoredOrder(items, ["c", "a"], (item) => item.id).map((item) => item.id)).toEqual(["c", "a", "b"]);
    expect(applyStoredOrder(items, undefined, (item) => item.id)).toBe(items);
    expect(applyStoredOrder(items, [], (item) => item.id)).toBe(items);
  });

  it("ignores ids that are not in the visible list", () => {
    const items = [{ id: "a" }, { id: "b" }];
    expect(applyStoredOrder(items, ["gone", "b"], (item) => item.id).map((item) => item.id)).toEqual(["b", "a"]);
  });
});

describe("splitEnvironmentOrder", () => {
  const environments = [{ id: "ssh" }, { id: "wsl" }, { id: "local" }];

  it("keeps environments after the active one in their arranged order", () => {
    expect(splitEnvironmentOrder(environments, "wsl", environment => environment.id)).toEqual({
      before: [{ id: "ssh" }],
      after: [{ id: "local" }],
    });
    expect(splitEnvironmentOrder(environments, "local", environment => environment.id)).toEqual({
      before: [{ id: "ssh" }, { id: "wsl" }],
      after: [],
    });
    expect(splitEnvironmentOrder(environments, "ssh", environment => environment.id)).toEqual({
      before: [],
      after: [{ id: "wsl" }, { id: "local" }],
    });
  });

  it("leaves every environment before the active slot when it is not listed", () => {
    expect(splitEnvironmentOrder(environments, "missing", environment => environment.id)).toEqual({
      before: [],
      after: environments,
    });
  });
});

describe("moveVisibleId", () => {
  it("moves an id before or after the drop target", () => {
    expect(moveVisibleId(["a", "b", "c"], "c", "a", false)).toEqual(["c", "a", "b"]);
    expect(moveVisibleId(["a", "b", "c"], "a", "b", true)).toEqual(["b", "a", "c"]);
    expect(moveVisibleId(["a", "b", "c"], "a", "a", false)).toEqual(["a", "b", "c"]);
    expect(moveVisibleId(["a", "b"], "a", "gone", false)).toEqual(["a", "b"]);
  });
});

describe("sidebar order stores", () => {
  it("persists environment and per-target project orders independently", () => {
    environmentOrderStore().set(["ssh-1", "local"]);
    projectOrderStore("local").set(["ws-b", "ws-a"]);
    projectOrderStore("ssh-1").set(["remote-b", "remote-a"]);

    expect(environmentOrderStore().snapshot()).toEqual(["ssh-1", "local"]);
    expect(projectOrderStore("local").snapshot()).toEqual(["ws-b", "ws-a"]);
    expect(projectOrderStore("ssh-1").snapshot()).toEqual(["remote-b", "remote-a"]);
    expect(globalThis.localStorage?.getItem("omp.sidebar.projectOrder.v1:ssh-1")).toBe(JSON.stringify(["remote-b", "remote-a"]));
  });

  it("keeps the drag MIME types distinct", () => {
    expect(SIDEBAR_ENVIRONMENT_DRAG_TYPE).not.toBe(SIDEBAR_PROJECT_DRAG_TYPE);
  });
});

describe("sidebarProjectOrder", () => {
  const record = (workspaceId: string, name: string): WorkspaceRecord => ({
    workspaceId: workspaceId as WorkspaceRecord["workspaceId"],
    name,
    lastOpenedAt: "2026-01-01T00:00:00.000Z",
    active: false,
  });
  const model: WorkspaceListReadModel = {
    workspaces: [record("beta", "Beta"), record("alpha", "Alpha"), record("gamma", "Gamma")],
  };

  it("prefers the arranged order over display names", () => {
    expect(sidebarProjectOrder(model, ["gamma", "beta"]).map((workspace) => workspace.workspaceId)).toEqual([
      "gamma",
      "beta",
      "alpha",
    ]);
  });

  it("falls back to the stable display-name order without an arrangement", () => {
    expect(sidebarProjectOrder(model).map((workspace) => workspace.workspaceId)).toEqual(["alpha", "beta", "gamma"]);
  });
});
