import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { GitProjectListReadModel, GitRepositoryId, GitRepositoryReadModel, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import { hostErrorMessage } from "../hostError";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { ProjectRepositoriesPane } from "./ProjectRepositories";

afterEach(cleanup);

const workspaceId = "ws-project" as WorkspaceId;

function list(over: Partial<GitProjectListReadModel> = {}): GitProjectListReadModel {
  return {
    workspaceId,
    isRepository: true,
    rootIsRepository: true,
    truncated: false,
    sampledAt: "2026-12-08T09:00:00Z",
    repositories: [
      {
        repositoryId: "repo_root" as GitRepositoryId, projectPath: "", name: "project", branch: "main", headOid: "aaaaaaaaaaaa",
        detached: false, unborn: false, upstream: "origin/main", ahead: 2, behind: 1, stashCount: 0,
        changedFiles: 3, conflictedFiles: 0, localBranches: ["main", "next"], branchesTruncated: false, registered: true,
      },
      {
        repositoryId: "repo_inner" as GitRepositoryId, projectPath: "packages/inner", name: "inner", branch: "feat/x", headOid: "bbbbbbbbbbbb",
        detached: false, unborn: false, ahead: 0, behind: 0, stashCount: 0, operation: "rebase",
        changedFiles: 5, conflictedFiles: 1, localBranches: ["feat/x"], branchesTruncated: true, registered: false,
      },
    ],
    ...over,
  };
}

function repository(over: Partial<GitRepositoryReadModel> = {}): GitRepositoryReadModel {
  return {
    workspaceId, isRepository: true, detached: false, unborn: false, ahead: 0, behind: 0, stashCount: 0,
    changes: [], ...over,
  };
}

function log() {
  return { workspaceId, commits: [], truncated: false, ahead: 0, behind: 0 };
}

function mount(query: (name: string, input?: unknown) => Promise<unknown>) {
  const client = { query: vi.fn(query), command: vi.fn(), subscribe: vi.fn(() => () => {}) } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider><ProjectRepositoriesPane client={client} workspaceId={workspaceId} workspaceName="project" /></PreviewModeProvider></I18nProvider>);
  return client;
}

function readClient(over: { list?: GitProjectListReadModel; repository?: GitRepositoryReadModel } = {}) {
  return mount(async (name: string) => {
    if (name === "git.projects.list") return over.list ?? list();
    if (name === "git.repository.get") return over.repository ?? repository();
    if (name === "git.log.list") return log();
    if (name === "git.branches.list") return { workspaceId, branches: [] };
    if (name === "git.worktrees.list") return { workspaceId, rootConfigured: false, worktrees: [] };
    if (name === "git.remotes.list") return { workspaceId, remotes: [] };
    if (name === "github.auth.get") return { available: false, authenticated: false };
    if (name === "git.diff.get") return { workspaceId, path: "src/inner.ts", target: "working", patch: "", binary: false, truncated: false, revision: "rev" };
    throw new Error(`unexpected query ${name}`);
  });
}

it("lists every repository under the project and expands one on demand", async () => {
  const client = readClient();
  expect(await screen.findByText("2 repositories · 8 changed files · 1 conflicted")).toBeTruthy();
  expect(screen.getByText("packages/inner")).toBeTruthy();
  // Collapsed rows already show the branch; the branch list and facts are the detail.
  expect(screen.getByText("feat/x")).toBeTruthy();
  expect(screen.queryByText("Local branches", { exact: false })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /inner/ }));
  expect(await screen.findByPlaceholderText(/Commit message/u)).toBeTruthy();
  expect(screen.queryByText("Local branches", { exact: false })).toBeNull();
  await waitFor(() => expect(client.query).toHaveBeenCalledWith("git.projects.list", { workspaceId }));
  expect(client.query).toHaveBeenCalledWith("git.repository.get", { workspaceId, repositoryPath: "packages/inner" });
});

it("rescans repositories and remounts the open panel on manual refresh", async () => {
  const client = readClient();
  expect(await screen.findByText("2 repositories · 8 changed files · 1 conflicted")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /inner/ }));
  await screen.findByPlaceholderText(/Commit message/u);
  const reads = () => vi.mocked(client.query).mock.calls.filter(([name]) => name === "git.repository.get").length;
  const before = reads();
  fireEvent.click(screen.getByRole("button", { name: "Rescan repositories" }));
  await waitFor(() => expect(client.query).toHaveBeenCalledWith("git.projects.list", { workspaceId, refresh: true }));
  await waitFor(() => expect(reads()).toBeGreaterThan(before));
});

it("opens the Git panel for a nested repository and reads its diff", async () => {
  const client = readClient({
    list: list({ rootIsRepository: false, isRepository: false, repositories: [list().repositories[1]!] }),
    repository: repository({
      branch: "feat/x",
      changes: [{ path: "src/inner.ts", index: "unmodified", worktree: "modified", conflicted: false }],
    }),
  });
  // A non-repository project opens every subproject and preloads its data.
  expect(await screen.findByText("packages/inner")).toBeTruthy();
  await waitFor(() => expect(client.query).toHaveBeenCalledWith("git.repository.get", { workspaceId, repositoryPath: "packages/inner" }));
  await waitFor(() => expect(client.query).toHaveBeenCalledWith("git.diff.get", { workspaceId, repositoryPath: "packages/inner", path: "src/inner.ts", target: "working" }));
  await waitFor(() => expect(client.query).toHaveBeenCalledWith("git.log.list", { workspaceId, repositoryPath: "packages/inner", limit: 30 }));
});

it("reports an older Host as an error instead of an empty project", async () => {
  const error = hostErrorMessage(Object.assign(new Error("This Host cannot scan for multiple repositories; please update the Host"), { code: "UNAVAILABLE" }), "fallback");
  mount(async () => { throw Object.assign(new Error("This Host cannot scan for multiple repositories; please update the Host"), { code: "UNAVAILABLE" }); });
  // The Host message is surfaced verbatim; the panel must not claim "no repositories".
  expect(await screen.findByText(error)).toBeTruthy();
  expect(screen.queryByText("No Git repositories in this project")).toBeNull();
});

it("says the scan was partial when the Host truncated it", async () => {
  mount(async () => list({ truncated: true }));
  expect(await screen.findByText(/only part of the tree was scanned/)).toBeTruthy();
});

it("fills the panel from the fixture in preview mode without calling the Host", async () => {
  window.history.replaceState({}, "", "/?preview=1");
  const client = { query: vi.fn(), command: vi.fn(), subscribe: vi.fn(() => () => {}) } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider><ProjectRepositoriesPane client={client} workspaceName="omp-web" /></PreviewModeProvider></I18nProvider>);
  expect(await screen.findByText("4 repositories · 9 changed files · 1 conflicted")).toBeTruthy();
  expect(screen.getByText("Demo")).toBeTruthy();
  expect(screen.getByText("vendor/agent-toolkit")).toBeTruthy();
  expect(client.query).not.toHaveBeenCalled();
});
