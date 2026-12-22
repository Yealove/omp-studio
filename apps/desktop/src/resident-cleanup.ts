/** Host-owned policy and scheduler for releasing idle resident Runtimes. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  DEFAULT_RESIDENT_CLEANUP_SETTINGS,
  type ResidentCleanupSettings,
  type ResidentProcessReadModel,
  type ResidentProcessRow,
  type ResidentReleaseInput,
  type ResidentReleaseResult,
} from "@omp-studio/client-contract";
import { writeJsonAtomic } from "@omp-studio/runtime-installer";
import type { ResidentCleanupHostPort } from "./resident-cleanup-shared.js";

const MIN_IDLE_MS = 5 * 60 * 1000;
const MAX_IDLE_MS = 365 * 24 * 60 * 60 * 1000;
const AUTOMATIC_BATCH_LIMIT = 3;
const CHECK_INTERVAL_MS = 60_000;

export interface ResidentCleanupController {
  inspect(): Promise<ResidentProcessReadModel>;
  release(input: ResidentReleaseInput): Promise<ResidentReleaseResult>;
  settings(): Promise<ResidentCleanupSettings>;
  setSettings(input: ResidentCleanupSettings): Promise<ResidentCleanupSettings>;
  dispose(): void;
}

export interface ResidentCleanupControllerOptions {
  readonly host: ResidentCleanupHostPort;
  readonly profileDirectory: string;
}

function normalizeSettings(input: ResidentCleanupSettings): ResidentCleanupSettings {
  const idleTimeoutMs = Math.trunc(input.idleTimeoutMs);
  if (!Number.isSafeInteger(idleTimeoutMs) || idleTimeoutMs < MIN_IDLE_MS || idleTimeoutMs > MAX_IDLE_MS) {
    throw new TypeError("idleTimeoutMs must be between 5 minutes and 365 days");
  }
  const maxResidents = input.maxResidents === null ? null : Math.trunc(input.maxResidents);
  if (maxResidents !== null && (!Number.isSafeInteger(maxResidents) || maxResidents < 1 || maxResidents > 100)) {
    throw new TypeError("maxResidents must be null or between 1 and 100");
  }
  const memoryLimitBytes = input.memoryLimitBytes === null ? null : Math.trunc(input.memoryLimitBytes);
  if (memoryLimitBytes !== null && (!Number.isSafeInteger(memoryLimitBytes) || memoryLimitBytes < 512 * 1024 * 1024 || memoryLimitBytes > 256 * 1024 * 1024 * 1024)) {
    throw new TypeError("memoryLimitBytes must be null or between 512 MiB and 256 GiB");
  }
  const protectedRecent = Math.trunc(input.protectedRecent);
  if (!Number.isSafeInteger(protectedRecent) || protectedRecent < 0 || protectedRecent > 20 ||
    (maxResidents !== null && protectedRecent >= maxResidents)) {
    throw new TypeError("protectedRecent must be between 0 and 20 and below maxResidents");
  }
  return {
    enabled: input.enabled === true,
    idleTimeoutMs,
    maxResidents,
    memoryLimitBytes,
    protectedRecent,
  };
}

/** Pure candidate selection shared by the scheduler and future simulations. */
export function planAutomaticReleases(
  rows: readonly ResidentProcessRow[],
  settings: ResidentCleanupSettings,
  memoryRoundsOverLimit: number,
): ReadonlyArray<{ row: ResidentProcessRow; minIdleMs: number }> {
  const recentIds = new Set([...rows]
    .sort((left, right) => Date.parse(right.lastUsedAt) - Date.parse(left.lastUsedAt) || left.sessionId.localeCompare(right.sessionId))
    .slice(0, settings.protectedRecent)
    .map(row => row.sessionId));
  const eligible = rows.filter(row => row.releaseable && row.idleMs !== undefined &&
    row.idleMs >= MIN_IDLE_MS && !recentIds.has(row.sessionId));
  const idleSorted = [...eligible].sort((left, right) => (right.idleMs ?? 0) - (left.idleMs ?? 0));
  const timedOut = settings.enabled ? idleSorted.filter(row => (row.idleMs ?? 0) >= settings.idleTimeoutMs) : [];
  const selected = new Map<string, { row: ResidentProcessRow; minIdleMs: number }>();
  for (const row of timedOut) selected.set(row.sessionId, { row, minIdleMs: settings.idleTimeoutMs });

  if (settings.enabled && settings.maxResidents !== null && rows.length > settings.maxResidents) {
    const needed = rows.length - settings.maxResidents - selected.size;
    for (const row of idleSorted.slice(0, Math.max(0, needed))) {
      if (!selected.has(row.sessionId)) selected.set(row.sessionId, { row, minIdleMs: MIN_IDLE_MS });
    }
  }
  if (settings.enabled && settings.memoryLimitBytes !== null && memoryRoundsOverLimit >= 2) {
    const total = rows.reduce((sum, row) => sum + (row.memoryBytes ?? 0), 0);
    if (total > settings.memoryLimitBytes) {
      const byMemory = [...eligible].filter(row => (row.memoryBytes ?? 0) > 0)
        .sort((left, right) => (right.memoryBytes ?? 0) - (left.memoryBytes ?? 0));
      for (const row of byMemory) {
        if (selected.size >= AUTOMATIC_BATCH_LIMIT) break;
        if (!selected.has(row.sessionId)) selected.set(row.sessionId, { row, minIdleMs: MIN_IDLE_MS });
      }
    }
  }
  return [...selected.values()].slice(0, AUTOMATIC_BATCH_LIMIT);
}

const controllers = new Map<string, ResidentCleanupController>();

export function residentCleanupFor(options: ResidentCleanupControllerOptions): ResidentCleanupController {
  const key = join(options.profileDirectory, "resident-cleanup.json");
  let controller = controllers.get(key);
  if (controller === undefined) {
    controller = createResidentCleanupController(options);
    controllers.set(key, controller);
  }
  return controller;
}

export function createResidentCleanupController(options: ResidentCleanupControllerOptions): ResidentCleanupController {
  const path = join(options.profileDirectory, "resident-cleanup.json");
  let cached: ResidentCleanupSettings = DEFAULT_RESIDENT_CLEANUP_SETTINGS;
  let running = false;
  let memoryRoundsOverLimit = 0;

  const settings = async (): Promise<ResidentCleanupSettings> => {
    try {
      const raw = JSON.parse(await readFile(path, "utf8")) as Partial<ResidentCleanupSettings>;
      cached = normalizeSettings({
        enabled: raw.enabled === true,
        idleTimeoutMs: raw.idleTimeoutMs ?? cached.idleTimeoutMs,
        maxResidents: raw.maxResidents === null ? null : raw.maxResidents ?? cached.maxResidents,
        memoryLimitBytes: raw.memoryLimitBytes === null ? null : raw.memoryLimitBytes ?? cached.memoryLimitBytes,
        protectedRecent: raw.protectedRecent ?? cached.protectedRecent,
      });
    } catch {
      // A missing or invalid policy file falls back to the last valid value.
    }
    return cached;
  };

  const setSettings = async (input: ResidentCleanupSettings): Promise<ResidentCleanupSettings> => {
    const next = normalizeSettings(input);
    await writeJsonAtomic(path, next);
    cached = next;
    if (!next.enabled) memoryRoundsOverLimit = 0;
    return next;
  };

  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const policy = await settings();
      if (!policy.enabled) return;
      const snapshot = await options.host.inspect();
      const totalMemory = snapshot.rows.reduce((sum, row) => sum + (row.memoryBytes ?? 0), 0);
      if (policy.memoryLimitBytes !== null && snapshot.memorySampled && totalMemory > policy.memoryLimitBytes) {
        memoryRoundsOverLimit += 1;
      } else {
        memoryRoundsOverLimit = 0;
      }
      const planned = planAutomaticReleases(snapshot.rows, policy, memoryRoundsOverLimit);
      for (const { row, minIdleMs } of planned) {
        const latest = await settings();
        if (!latest.enabled) return;
        await options.host.release({
          sessionId: row.sessionId,
          instanceId: row.instanceId,
          activityRevision: row.activityRevision,
          minIdleMs,
        });
      }
    } catch {
      // Policy failures never change the pool; the next tick re-reads the truth.
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), CHECK_INTERVAL_MS);
  timer.unref?.();

  return {
    inspect: () => options.host.inspect(),
    release: input => options.host.release(input),
    settings,
    setSettings,
    dispose() { clearInterval(timer); },
  };
}
