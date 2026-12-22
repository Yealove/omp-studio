import assert from "node:assert/strict";
import test from "node:test";
import type { ResidentCleanupSettings, ResidentProcessRow } from "@omp-studio/client-contract";
import { planAutomaticReleases } from "../src/resident-cleanup.js";

const POLICY: ResidentCleanupSettings = {
  enabled: true,
  idleTimeoutMs: 60 * 60_000,
  maxResidents: 8,
  memoryLimitBytes: null,
  protectedRecent: 1,
};

function row(sessionId: string, idleMinutes: number, options: Partial<ResidentProcessRow> = {}): ResidentProcessRow {
  return {
    sessionId: sessionId as ResidentProcessRow["sessionId"],
    instanceId: `${sessionId}-1`,
    activityRevision: 0,
    workspaceId: "workspace" as ResidentProcessRow["workspaceId"],
    workspaceName: "Project",
    phase: "idle",
    startedAt: new Date(Date.now() - 86_400_000).toISOString(),
    idleSince: new Date(Date.now() - idleMinutes * 60_000).toISOString(),
    idleMs: idleMinutes * 60_000,
    lastUsedAt: new Date(Date.now() - idleMinutes * 60_000).toISOString(),
    releaseable: true,
    blockReasons: [],
    shared: false,
    ...options,
  };
}

test("idle timeout selects only expired, unprotected residents", () => {
  const rows = [row("recent", 2), row("half-hour", 30), row("hour", 60), row("old", 180)];
  const plan = planAutomaticReleases(rows, POLICY, 0);
  assert.deepEqual(plan.map(item => item.row.sessionId), ["old", "hour"]);
});

test("recent protection is computed before pressure selection", () => {
  const rows = [row("old", 200), row("newer", 190)];
  const plan = planAutomaticReleases(rows, POLICY, 0);
  assert.deepEqual(plan.map(item => item.row.sessionId), ["old"]);
});

test("count pressure stops at the batch limit and respects protected rows", () => {
  const rows = [
    row("protected", 900, { lastUsedAt: new Date().toISOString() }),
    ...[1, 2, 3, 4, 5, 6].map(index => row(`idle-${index}`, 10 + index)),
  ];
  const plan = planAutomaticReleases(rows, { ...POLICY, idleTimeoutMs: 365 * 86_400_000, maxResidents: 3, protectedRecent: 1 }, 0);
  assert.equal(plan.length, 3);
  assert.equal(plan.some(item => item.row.sessionId === "protected"), false);
});

test("memory pressure needs two consecutive over-limit rounds", () => {
  const rows = [row("big", 10, { memoryBytes: 8 * 1024 ** 3 })];
  const policy = { ...POLICY, idleTimeoutMs: 365 * 86_400_000, memoryLimitBytes: 4 * 1024 ** 3, protectedRecent: 0 };
  assert.equal(planAutomaticReleases(rows, policy, 0).length, 0);
  assert.equal(planAutomaticReleases(rows, policy, 2).length, 1);
});

test("unknown idle time and blocked rows are never automatic targets", () => {
  const rows = [
    row("unknown", 500, { idleMs: undefined, idleSince: undefined } as unknown as Partial<ResidentProcessRow>),
    row("busy", 500, { releaseable: false, blockReasons: ["running"] }),
  ];
  assert.deepEqual(planAutomaticReleases(rows, POLICY, 0), []);
});
