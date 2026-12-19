/**
 * 侧栏「项目 / 会话列表」与 Explorer 文件树展开状态的本地记忆。
 *
 * localStorage 级 Renderer UI 记忆（与 appSettings 同介质），不进 Host。
 * 读写全容错：存储被阻塞或内容损坏时静默退回「无记忆」。
 * 预览模式不写入，避免演示 fixture 污染真实工作区记忆。
 */

import { CHAT_WORKSPACE_ID } from "@omp-studio/client-contract";
import { unifiedProjectKey } from "../workspaces/unifiedProjects";
import { FAMILY_PAGE_SIZE, INITIAL_FAMILY_LIMIT } from "./directory/sorting";

const EXPANDED_PROJECTS_KEY = "omp.sidebar.expandedProjects";
/** 旧版按执行环境分桶的记忆；读取时并入统一键空间。 */
const PER_TARGET_EXPANDED_PROJECTS_KEY = "omp.sidebar.expandedProjects.v1";
const EXPLORER_EXPANSION_KEY = "omp.sidebar.explorerExpansion";

/* 上限只防存储无限膨胀；正常使用远达不到。 */
const MAX_PROJECTS = 256;
const MAX_PATHS_PER_WORKSPACE = 512;
const MAX_WORKSPACES = 64;

export type ExpandedProjectsMemory =
  | { readonly restored: false }
  | { readonly restored: true; readonly ids: ReadonlySet<string> };

function readStorage(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    /* 存储被阻塞时记忆只活在本次会话内存里。 */
  }
}

function stringArray(value: unknown, cap: number): string[] | undefined {
  if (!Array.isArray(value) || value.length > cap) return undefined;
  const items: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length === 0 || item.length > 512) return undefined;
    items.push(item);
  }
  return items;
}

/** 旧版按执行环境分桶的裸 id → 统一键（`<target>:<workspace>`）。 */
function migratePerTarget(map: Record<string, unknown>): { ids: Set<string>; chatExpanded: boolean } {
  const ids = new Set<string>();
  let chatExpanded = false;
  for (const [targetKey, value] of Object.entries(map)) {
    const list = stringArray(value, MAX_PROJECTS);
    if (list === undefined) continue;
    for (const id of list) {
      if (id === CHAT_WORKSPACE_ID) { chatExpanded = true; continue; }
      ids.add(id.includes(":") ? id : unifiedProjectKey(targetKey === "local" ? null : targetKey, id));
    }
  }
  return { ids, chatExpanded };
}

/**
 * 读取存储里的统一展开集合。项目键带上执行环境前缀，因此一份记忆同时服务
 * 所有环境；Chat 不是真实工作区，只用一个布尔位记录它是否展开。
 */
function readStoredProjects(): { ids: Set<string>; chatExpanded: boolean } | undefined {
  const raw = readStorage(EXPANDED_PROJECTS_KEY);
  if (raw !== null) {
    try {
      const stored = JSON.parse(raw) as Record<string, unknown>;
      if (!stored || typeof stored !== "object" || Array.isArray(stored)) return undefined;
      if (typeof stored.expandedProjects !== "object") {
        // `{ local: [...], "ssh-1": [...] }`：旧版分桶记忆。
        return migratePerTarget(stored);
      }
      const ids = stringArray(stored.expandedProjects, MAX_PROJECTS);
      if (ids === undefined) return undefined;
      const expanded = new Set(ids.map(id => id.includes(":") ? id : unifiedProjectKey(null, id)));
      // Older saved lists have no explicit Chat expansion preference.
      const chatExpanded = stored.chatExpanded !== false;
      if (chatExpanded) expanded.add(CHAT_WORKSPACE_ID);
      return { ids: expanded, chatExpanded };
    } catch {
      return undefined;
    }
  }
  const legacy = readStorage(PER_TARGET_EXPANDED_PROJECTS_KEY);
  if (legacy === null) return undefined;
  try {
    const map = JSON.parse(legacy) as Record<string, unknown>;
    if (!map || typeof map !== "object" || Array.isArray(map)) return undefined;
    return migratePerTarget(map);
  } catch {
    return undefined;
  }
}

function writeStoredProjects(ids: ReadonlySet<string>, chatExpanded: boolean): void {
  const expandedProjects = [...ids].filter(id => id !== CHAT_WORKSPACE_ID).slice(0, MAX_PROJECTS);
  writeStorage(EXPANDED_PROJECTS_KEY, JSON.stringify({ expandedProjects, chatExpanded }));
}

/**
 * 读取侧栏项目的展开记忆。不传执行环境时返回完整集合（含各环境的统一键）；
 * 传执行环境时只返回该环境的项目，并去掉前缀，供按环境分组的侧栏使用。
 *
 * 旧版全局键里的裸 id 迁移为本地环境键；完全没有记忆返回 `{ restored: false }`，
 * 调用方据此保留「首启默认展开活动项目」的行为。
 */
export function readExpandedProjects(targetKey?: string | null): ExpandedProjectsMemory {
  const stored = readStoredProjects();
  if (stored === undefined) return { restored: false };
  if (targetKey === undefined || targetKey === null) return { restored: true, ids: stored.ids };
  const prefix = `${targetKey}:`;
  const ids = new Set<string>();
  for (const id of stored.ids) {
    if (id.startsWith(prefix)) ids.add(id.slice(prefix.length));
    else if (!id.includes(":") && targetKey === "local") ids.add(id);
  }
  if (targetKey === "local" && stored.chatExpanded) ids.add(CHAT_WORKSPACE_ID);
  return { restored: true, ids };
}

/** 写入完整展开集合（统一键）。 */
export function writeExpandedProjects(ids: ReadonlySet<string>): void;
/** 只替换一个执行环境的记忆，其它环境保持不变。 */
export function writeExpandedProjects(targetKey: string, ids: ReadonlySet<string>): void;
export function writeExpandedProjects(keyOrIds: string | ReadonlySet<string>, maybeIds?: ReadonlySet<string>): void {
  if (typeof keyOrIds !== "string") {
    writeStoredProjects(keyOrIds, keyOrIds.has(CHAT_WORKSPACE_ID));
    return;
  }
  if (maybeIds === undefined) return;
  const targetKey = keyOrIds;
  const current = readStoredProjects();
  const prefix = `${targetKey}:`;
  const next = new Set([...(current?.ids ?? [])].filter(id => !id.startsWith(prefix)));
  let chatExpanded = current?.chatExpanded ?? false;
  if (targetKey === "local") chatExpanded = maybeIds.has(CHAT_WORKSPACE_ID);
  for (const id of maybeIds) {
    if (id === CHAT_WORKSPACE_ID) continue;
    next.add(id.includes(":") ? id : unifiedProjectKey(targetKey === "local" ? null : targetKey, id));
  }
  writeStoredProjects(next, chatExpanded);
}

/** 读取一个工作区记忆的 Explorer 展开目录路径（工作区相对路径）。 */
export function readExplorerExpansion(workspaceId: string): ReadonlySet<string> {
  const raw = readStorage(EXPLORER_EXPANSION_KEY);
  if (raw === null) return new Set();
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const paths = stringArray(value[workspaceId], MAX_PATHS_PER_WORKSPACE);
    return new Set(paths ?? []);
  } catch {
    return new Set();
  }
}

/** 写入一个工作区的展开路径；空集合删除该工作区条目。 */
export function writeExplorerExpansion(workspaceId: string, paths: ReadonlySet<string>): void {
  let stored: Record<string, unknown> = {};
  try {
    const raw = readStorage(EXPLORER_EXPANSION_KEY);
    if (raw !== null) stored = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    /* 损坏内容从空重建。 */
  }
  if (paths.size === 0) delete stored[workspaceId];
  else stored[workspaceId] = [...paths].slice(0, MAX_PATHS_PER_WORKSPACE);
  const keys = Object.keys(stored);
  if (keys.length > MAX_WORKSPACES) {
    for (const key of keys.slice(0, keys.length - MAX_WORKSPACES)) delete stored[key];
  }
  writeStorage(EXPLORER_EXPANSION_KEY, JSON.stringify(stored));
}

/** 测试辅助：清空本模块全部存储，保证用例间互不泄漏。 */
export function __resetExpandMemoryForTests(): void {
  try {
    globalThis.localStorage?.removeItem(EXPANDED_PROJECTS_KEY);
    globalThis.localStorage?.removeItem(PER_TARGET_EXPANDED_PROJECTS_KEY);
    globalThis.localStorage?.removeItem(EXPLORER_EXPANSION_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * 项目展开与分页记忆，供侧栏与工作区共享。
 *
 * 展开集合按执行环境统一存储；构造时传入 `targetKey` 的实例只投影该环境
 * （按环境分组的面板用），写回时只替换自己的桶，不影响其它环境。
 */
export class SidebarProjectList {
  readonly memory: ExpandedProjectsMemory;
  private readonly targetKey: string | null;
  private readonly persist: boolean;
  private state: {
    expanded: ReadonlySet<string>;
    limits: Record<string, number>;
    /** True once the expanded set comes from storage or a user toggle. */
    remembered: boolean;
  };
  private listeners = new Set<() => void>();
  constructor(targetKey: string | null = null, options: { persist?: boolean } = {}) {
    this.targetKey = targetKey;
    this.persist = options.persist !== false;
    this.memory = readExpandedProjects(targetKey ?? undefined);
    const fallback = targetKey === null || targetKey === "local" ? CHAT_WORKSPACE_ID : undefined;
    this.state = {
      expanded: this.memory.restored ? this.memory.ids : new Set<string>(fallback ? [fallback] : []),
      limits: {},
      remembered: this.memory.restored,
    };
  }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.state;

  /** 首启默认展开活动项目；一旦有记忆或用户操作过就不再介入。 */
  expandInitially(key: string) {
    if (!this.state.remembered) this.expand(key);
  }

  expand(key: string) {
    if (!this.state.expanded.has(key)) this.update(new Set(this.state.expanded).add(key), this.state.limits);
  }

  collapse(key: string) {
    const { expanded, limits } = this.state;
    const nextExpanded = expanded.has(key) ? new Set([...expanded].filter(id => id !== key)) : expanded;
    const { [key]: removed, ...remaining } = limits;
    this.update(nextExpanded, removed === undefined ? limits : remaining);
  }

  toggle(key: string) {
    if (this.state.expanded.has(key)) this.collapse(key);
    else this.expand(key);
  }

  /** This is a count of projected families, independent of Host page sizes. */
  showMore(key: string) {
    this.setLimit(key, (this.state.limits[key] ?? INITIAL_FAMILY_LIMIT) + FAMILY_PAGE_SIZE);
  }

  setLimit(key: string, limit: number) {
    if (this.state.limits[key] !== limit) this.update(this.state.expanded, { ...this.state.limits, [key]: limit });
  }

  setExpanded(update: (value: ReadonlySet<string>) => ReadonlySet<string>) {
    const expanded = update(this.state.expanded);
    if (expanded === this.state.expanded) return;
    this.update(expanded, this.state.limits);
  }

  setLimits(update: (value: Record<string, number>) => Record<string, number>) {
    const limits = update(this.state.limits);
    if (limits === this.state.limits) return;
    this.state = { ...this.state, limits };
    for (const notify of this.listeners) notify();
  }

  private update(expanded: ReadonlySet<string>, limits: Record<string, number>) {
    if (expanded === this.state.expanded && limits === this.state.limits) return;
    if (expanded !== this.state.expanded) {
      this.state = { expanded, limits, remembered: true };
      // 预览 fixture 不写真实记忆；真实环境按执行目标分别保存，切换环境后恢复。
      if (this.persist) {
        if (this.targetKey === null) writeExpandedProjects(expanded);
        else writeExpandedProjects(this.targetKey, expanded);
      }
    } else {
      this.state = { ...this.state, limits };
    }
    for (const notify of this.listeners) notify();
  }
}
