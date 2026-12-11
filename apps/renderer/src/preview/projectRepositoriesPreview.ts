/**
 * Demo repositories for the multi-repository panel.
 *
 * The story is one project directory holding several repositores: the
 * project itself, a nested package that is its own repository, and a
 * vendored dependency. Two of them are dirty and one is in a rebase, so the
 * panel has something to summarize.
 */

import type {
  GitDiffReadModel,
  GitFileChange,
  GitLogListReadModel,
  GitProjectListReadModel,
  GitProjectRepositoryRecord,
  GitRepositoryId,
  GitRepositoryReadModel,
  WorkspaceId,
} from "@omp-studio/client-contract";
import { PREVIEW_GIT_LOG } from "./fixtures";
import { demoPath } from "./demoPaths";

export const PREVIEW_PROJECT_ROOT = demoPath("omp-web");

function record(over: Partial<GitProjectRepositoryRecord> & Pick<GitProjectRepositoryRecord, "projectPath" | "name">): GitProjectRepositoryRecord {
  return {
    repositoryId: `repo_demo_${over.projectPath.replaceAll("/", "_") || "root"}` as GitRepositoryId,
    detached: false,
    unborn: false,
    ahead: 0,
    behind: 0,
    stashCount: 0,
    changedFiles: 0,
    conflictedFiles: 0,
    localBranches: ["main"],
    branchesTruncated: false,
    registered: false,
    ...over,
  };
}

export function getPreviewProjectRepositories(zh = false): GitProjectListReadModel {
  return {
    workspaceId: "preview-git" as WorkspaceId,
    isRepository: true,
    rootIsRepository: true,
    truncated: false,
    sampledAt: "2026-12-08T09:00:00Z",
    repositories: [
      record({
        projectPath: "",
        name: "omp-web",
        branch: "main",
        headOid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        upstream: "origin/main",
        ahead: 2,
        behind: 1,
        changedFiles: 3,
        conflictedFiles: 0,
        localBranches: ["main", "feat/dock-presets", "fix/diff-resizer"],
        registered: true,
      }),
      record({
        projectPath: "packages/runtime-bridge",
        name: "runtime-bridge",
        branch: "feat/typed-events",
        headOid: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        upstream: "origin/feat/typed-events",
        ahead: 0,
        behind: 4,
        operation: "rebase",
        changedFiles: 6,
        conflictedFiles: 1,
        localBranches: ["feat/typed-events", "main"],
      }),
      record({
        projectPath: "vendor/agent-toolkit",
        name: "agent-toolkit",
        branch: "v1.4.2",
        headOid: "cccccccccccccccccccccccccccccccccccccccc",
        detached: true,
        stashCount: 1,
        localBranches: ["v1.4.2", "v1.4.1"],
      }),
      {
        ...record({ projectPath: "tools/legacy-cli", name: "legacy-cli" }),
        unavailableReason: zh ? "目录不可读（权限被拒绝）" : "Directory is not readable (permission denied)",
      },
    ],
  };
}


/** Demo changes for the embedded repository panel, derived from the row tally. */
function previewChanges(row: GitProjectRepositoryRecord): GitFileChange[] {
  const paths = ["src/index.ts", "src/runtime.ts", "README.md", "config.yml"];
  return Array.from({ length: row.changedFiles }, (_, index): GitFileChange => {
    const conflicted = index < row.conflictedFiles;
    const indexState = index === 0 && !conflicted ? "modified" as const : "unmodified" as const;
    const worktree = conflicted ? "conflicted" as const : index === 0 ? "unmodified" as const : index === 1 ? "modified" as const : index === 2 ? "untracked" as const : "modified" as const;
    return { path: paths[index] ?? `src/file-${index + 1}.ts`, index: indexState, worktree, conflicted };
  });
}

export function getPreviewProjectRepository(row: GitProjectRepositoryRecord): GitRepositoryReadModel {
  const changes = previewChanges(row);
  return {
    workspaceId: "preview-git" as WorkspaceId,
    isRepository: row.unavailableReason === undefined,
    repositoryId: row.repositoryId,
    ...(row.branch === undefined ? {} : { branch: row.branch }),
    ...(row.headOid === undefined ? {} : { headOid: row.headOid }),
    detached: row.detached,
    unborn: row.unborn,
    ...(row.upstream === undefined ? {} : { upstream: row.upstream }),
    ahead: row.ahead,
    behind: row.behind,
    stashCount: row.stashCount,
    ...(row.operation === undefined ? {} : { operation: row.operation }),
    changes,
    insertions: changes.length * 3,
    deletions: changes.length,
    ...(row.unavailableReason === undefined ? {} : { unavailableReason: row.unavailableReason }),
  };
}

export function getPreviewProjectLog(row: GitProjectRepositoryRecord): GitLogListReadModel {
  return {
    workspaceId: "preview-git" as WorkspaceId,
    commits: PREVIEW_GIT_LOG.commits as unknown as GitLogListReadModel["commits"],
    truncated: false,
    ...(row.headOid === undefined ? {} : { headOid: row.headOid }),
    ...(row.upstream === undefined ? {} : { upstream: row.upstream }),
    ahead: row.ahead,
    behind: row.behind,
  };
}

export function getPreviewProjectDiff(path: string): GitDiffReadModel {
  return {
    workspaceId: "preview-git" as WorkspaceId,
    path,
    target: "working",
    patch: `diff --git a/${path} b/${path}\nindex 0000000..1111111 100644\n--- a/${path}\n+++ b/${path}\n@@ -1,3 +1,4 @@\n export const value = 1;\n+export const changed = true;\n`,
    binary: false,
    truncated: false,
    revision: "preview",
  };
}
