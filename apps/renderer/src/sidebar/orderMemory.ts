import { useSyncExternalStore } from "react";

/**
 * Sidebar manual ordering.
 *
 * Environments and each target's projects keep a user-defined id order in
 * localStorage. Ids the stored order does not know yet keep their incoming
 * order and appear after the arranged rows, so a newly opened project never
 * pushes existing rows around. The environment list is frozen to its first
 * observed order and then only changed by an explicit move.
 */

const ENVIRONMENT_KEY = "omp.sidebar.environmentOrder.v1";
const PROJECT_KEY = "omp.sidebar.projectOrder.v1";
/* Cap only guards storage; real lists are far smaller. */
const MAX_ORDER = 512;
const EMPTY_ORDER: ReadonlyArray<string> = [];

export const SIDEBAR_ENVIRONMENT_DRAG_TYPE = "application/x-omp-sidebar-environment";
export const SIDEBAR_PROJECT_DRAG_TYPE = "application/x-omp-sidebar-project";

function readOrder(key: string): ReadonlyArray<string> | undefined {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (raw === null || raw === undefined) return undefined;
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return undefined;
    const ids = value.filter((item): item is string => typeof item === "string" && item.length > 0 && item.length <= 512);
    if (ids.length !== value.length) return undefined;
    return [...new Set(ids)].slice(0, MAX_ORDER);
  } catch {
    return undefined;
  }
}

function writeOrder(key: string, ids: ReadonlyArray<string>): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(ids.slice(0, MAX_ORDER)));
  } catch {
    /* A full or unavailable store only loses the arrangement, never the list. */
  }
}

class SidebarOrderStore {
  #ids: ReadonlyArray<string> | undefined;
  #listeners = new Set<() => void>();
  constructor(readonly key: string) {
    this.#ids = readOrder(key);
  }
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };
  /** `undefined` means the user has not arranged this list yet. */
  snapshot = (): ReadonlyArray<string> | undefined => this.#ids;
  set = (ids: ReadonlyArray<string>): void => {
    const next = [...new Set(ids)].slice(0, MAX_ORDER);
    if (this.#ids !== undefined && this.#ids.length === next.length && this.#ids.every((id, index) => id === next[index])) return;
    this.#ids = next;
    writeOrder(this.key, next);
    for (const listener of this.#listeners) listener();
  };
  resetForTests = (): void => { this.#ids = undefined; };
}

const environments = new SidebarOrderStore(ENVIRONMENT_KEY);
const projects = new Map<string, SidebarOrderStore>();

export function environmentOrderStore(): SidebarOrderStore {
  return environments;
}

export function projectOrderStore(targetKey: string): SidebarOrderStore {
  let store = projects.get(targetKey);
  if (!store) {
    store = new SidebarOrderStore(`${PROJECT_KEY}:${targetKey}`);
    projects.set(targetKey, store);
  }
  return store;
}

/** Apply an arranged id order; ids the order does not mention keep their input order. */
export function applyStoredOrder<T>(
  items: ReadonlyArray<T>,
  order: ReadonlyArray<string> | undefined,
  keyOf: (item: T) => string,
): ReadonlyArray<T> {
  if (order === undefined || order.length === 0) return items;
  const rank = new Map<string, number>();
  for (const [index, id] of order.entries()) if (!rank.has(id)) rank.set(id, index);
  // Array.prototype.sort is stable, so unknown ids keep their incoming order.
  return [...items].sort((left, right) => {
    const leftRank = rank.get(keyOf(left));
    const rightRank = rank.get(keyOf(right));
    if (leftRank === undefined && rightRank === undefined) return 0;
    if (leftRank === undefined) return 1;
    if (rightRank === undefined) return -1;
    return leftRank - rightRank;
  });
}

/**
 * Peers around the active environment, so a renderer can keep the arranged
 * order and tag the active one instead of rendering it first.
 */
export function splitEnvironmentOrder<T>(
  environments: ReadonlyArray<T>,
  activeKey: string,
  keyOf: (environment: T) => string,
): { before: ReadonlyArray<T>; after: ReadonlyArray<T> } {
  const index = environments.findIndex(environment => keyOf(environment) === activeKey);
  return {
    before: index > 0 ? environments.slice(0, index) : [],
    after: index >= 0 ? environments.slice(index + 1) : [...environments],
  };
}

/** Move `from` next to `to` in a visible id list; unknown ids leave the list unchanged. */
export function moveVisibleId(
  visible: ReadonlyArray<string>,
  from: string,
  to: string,
  after: boolean,
): ReadonlyArray<string> {
  if (from === to) return visible;
  const rest = visible.filter(id => id !== from);
  const target = rest.indexOf(to);
  if (target < 0) return visible;
  const next = [...rest];
  next.splice(after ? target + 1 : target, 0, from);
  return next;
}

export function useEnvironmentOrder(): ReadonlyArray<string> | undefined {
  const store = environmentOrderStore();
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}

export function useProjectOrder(targetKey: string): ReadonlyArray<string> {
  const store = projectOrderStore(targetKey);
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot) ?? EMPTY_ORDER;
}

/** Test helper: forget cached stores and their localStorage entries. */
export function __resetOrderMemoryForTests(): void {
  environments.resetForTests();
  projects.clear();
  try {
    const keys: string[] = [];
    for (let index = 0; index < (globalThis.localStorage?.length ?? 0); index++) {
      const key = globalThis.localStorage?.key(index);
      if (key) keys.push(key);
    }
    for (const key of keys) if (key === ENVIRONMENT_KEY || key.startsWith(PROJECT_KEY)) globalThis.localStorage?.removeItem(key);
  } catch {
    /* ignore */
  }
}
