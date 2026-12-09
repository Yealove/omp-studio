/**
 * Demo repositories for the multi-repository panel.
 *
 * The story is one project directory holding several repositores: the
 * project itself, a nested package that is its own repository, and a
 * vendored dependency. Two of them are dirty and one is in a rebase, so the
 * panel has something to summarize.
 */

import type { GitProjectListReadModel, GitProjectRepositoryRecord, GitRepositoryId, WorkspaceId } from "@omp-studio/client-contract";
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
