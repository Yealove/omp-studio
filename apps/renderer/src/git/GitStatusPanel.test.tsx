import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type {
  GitProjectListReadModel,
  GitProjectRepositoryRecord,
  GitRepositoryId,
  GitRepositoryReadModel,
  StudioClient,
  WorkspaceId,
} from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { GitWorkbench } from "./GitWorkbench";
import { GitWorkspaceProvider } from "./GitWorkspaceContext";

afterEach(() => { cleanup(); window.history.replaceState({}, "", "/"); localStorage.clear(); });

const workspaceId = "ws-not-a-repository" as WorkspaceId;

function repository(over: Partial<GitRepositoryReadModel> = {}): GitRepositoryReadModel {
  return { workspaceId, isRepository: true, detached: false, unborn: false, ahead: 0, behind: 0, stashCount: 0, changes: [], ...over };
}

function nestedRow(): GitProjectRepositoryRecord {
  return {
    repositoryId: "repo_nested" as GitRepositoryId,
    projectPath: "apps/one",
    name: "one",
    branch: "main",
    headOid: "bbbbbbbbbbbb",
    detached: false,
    unborn: false,
    ahead: 0,
    behind: 0,
    stashCount: 0,
    changedFiles: 2,
    conflictedFiles: 0,
    localBranches: ["main"],
    branchesTruncated: false,
    registered: false,
  };
}

it("replaces the project Git views with grouped subprojects when the root is not a repository", async () => {
  const list: GitProjectListReadModel = {
    workspaceId,
    isRepository: false,
    rootIsRepository: false,
    truncated: false,
    sampledAt: "2026-12-10T00:00:00Z",
    repositories: [nestedRow()],
  };
  const client = {
    query: vi.fn(async (name: string, input: { repositoryPath?: string }) => {
      if (name === "git.repository.get") return input.repositoryPath === undefined ? repository({ isRepository: false }) : repository({ branch: "main" });
      if (name === "git.projects.list") return list;
      if (name === "git.branches.list") return { workspaceId, branches: [] };
      if (name === "git.worktrees.list") return { workspaceId, rootConfigured: false, worktrees: [] };
      if (name === "git.remotes.list") return { workspaceId, remotes: [] };
      if (name === "github.auth.get") return { available: false, authenticated: false };
      if (name === "git.log.list") return { workspaceId, commits: [], truncated: false, ahead: 0, behind: 0 };
      if (name === "git.diff.get") return { workspaceId, path: "src/inner.ts", target: "working", patch: "", binary: false, truncated: false, revision: "rev" };
      throw new Error(`unexpected query ${name}`);
    }),
    command: vi.fn(),
    subscribe: vi.fn(() => () => {}),
  } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider><GitWorkspaceProvider client={client} workspaceId={workspaceId}>
    <GitWorkbench client={client} workspaceId={workspaceId} workspaceName="project" visible worktrees={null} onReference={vi.fn()} />
  </GitWorkspaceProvider></PreviewModeProvider></I18nProvider>);
  expect(await screen.findByText("apps/one")).toBeTruthy();
  expect(screen.queryByRole("tab", { name: "Issues" })).toBeNull();
  expect(screen.queryByText(/not a Git repository/i)).toBeNull();
});
