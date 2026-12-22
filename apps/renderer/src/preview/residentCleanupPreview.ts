import {
  DEFAULT_RESIDENT_CLEANUP_SETTINGS,
  type ResidentCleanupSettings,
  type ResidentProcessRow,
} from "@omp-studio/client-contract";

type Fixture = Omit<ResidentProcessRow, "sessionId" | "workspaceId" | "startedAt" | "idleSince" | "lastUsedAt" | "title" | "workspaceName" | "idleMs"> & {
  readonly titleZh: string;
  readonly titleEn: string;
  readonly projectZh: string;
  readonly projectEn: string;
  readonly idleMinutes: number | undefined;
};

const FIXTURES: readonly Fixture[] = [
  {
    instanceId: "preview-current", activityRevision: 1, phase: "idle", blockReasons: ["active"],
    releaseable: false, shared: false, memoryBytes: 612 * 1024 * 1024, idleMinutes: 4,
    titleZh: "重构工作台布局", titleEn: "Refactor workbench layout", projectZh: "OMP Studio", projectEn: "OMP Studio",
  },
  {
    instanceId: "preview-running", activityRevision: 3, phase: "running", blockReasons: ["running"],
    releaseable: false, shared: false, memoryBytes: 528 * 1024 * 1024, idleMinutes: undefined,
    titleZh: "修复终端连接问题", titleEn: "Fix terminal connection", projectZh: "OMP Studio", projectEn: "OMP Studio",
  },
  {
    instanceId: "preview-idle-1", activityRevision: 2, phase: "idle", blockReasons: [],
    releaseable: true, shared: false, memoryBytes: 486 * 1024 * 1024, idleMinutes: 95,
    titleZh: "优化会话列表", titleEn: "Optimize conversation list", projectZh: "OMP Studio", projectEn: "OMP Studio",
  },
  {
    instanceId: "preview-idle-2", activityRevision: 1, phase: "idle", blockReasons: [],
    releaseable: true, shared: false, memoryBytes: 412 * 1024 * 1024, idleMinutes: 320,
    titleZh: "设计设置页面", titleEn: "Design settings page", projectZh: "OMP Studio", projectEn: "OMP Studio",
  },
  {
    instanceId: "preview-idle-3", activityRevision: 1, phase: "idle", blockReasons: [],
    releaseable: true, shared: false, memoryBytes: 389 * 1024 * 1024, idleMinutes: 1_510,
    titleZh: "数据库迁移方案", titleEn: "Database migration plan", projectZh: "Backend API", projectEn: "Backend API",
  },
  {
    instanceId: "preview-waiting", activityRevision: 4, phase: "waiting", blockReasons: ["waiting"],
    releaseable: false, shared: false, memoryBytes: 328 * 1024 * 1024, idleMinutes: 12,
    titleZh: "分析日志", titleEn: "Analyze logs", projectZh: "Backend API", projectEn: "Backend API",
  },
];

export function previewResidentRows(zh: boolean, now = Date.now()): ResidentProcessRow[] {
  return FIXTURES.map((fixture, index) => ({
    sessionId: `preview-session-${index}` as ResidentProcessRow["sessionId"],
    workspaceId: `preview-workspace-${index}` as ResidentProcessRow["workspaceId"],
    startedAt: new Date(now - (fixture.idleMinutes ?? 15) * 60_000 - 8 * 60 * 60_000).toISOString(),
    ...(fixture.idleMinutes === undefined ? {} : {
      idleSince: new Date(now - fixture.idleMinutes * 60_000).toISOString(),
      idleMs: fixture.idleMinutes * 60_000,
    }),
    lastUsedAt: new Date(now - (fixture.idleMinutes ?? 1) * 60_000).toISOString(),
    title: zh ? fixture.titleZh : fixture.titleEn,
    workspaceName: zh ? fixture.projectZh : fixture.projectEn,
    ...Object.fromEntries(Object.entries(fixture).filter(([key]) =>
      !["titleZh", "titleEn", "projectZh", "projectEn", "idleMinutes"].includes(key))),
  })) as ResidentProcessRow[];
}

export const PREVIEW_CLEANUP_SETTINGS: ResidentCleanupSettings = { ...DEFAULT_RESIDENT_CLEANUP_SETTINGS };
