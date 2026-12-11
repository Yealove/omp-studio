import assert from "node:assert/strict";
import test from "node:test";
import type {
  GitRepositoryReadModel,
  GitRepositoryScope,
  WorkspaceId,
} from "@omp-studio/client-contract";
import type { HostBackend } from "@omp-studio/studio-host";
import {
  createDefaultHostDiagnosticsFactory,
  StudioHostClientFacade,
  type HostGitService,
} from "../src/index.js";

const workspaceId = "workspace" as WorkspaceId;

function repositoryReadModel(): GitRepositoryReadModel {
  return {
    workspaceId,
    isRepository: true,
    detached: false,
    unborn: false,
    ahead: 0,
    behind: 0,
    stashCount: 0,
    changes: [],
  };
}

function facade(git: HostGitService): StudioHostClientFacade {
  return new StudioHostClientFacade({
    authority: { authorityId: "authority" as never, authorityEpoch: 1 as never },
    platform: "win32",
    arch: "x64",
    backend: {} as HostBackend,
    capabilityManifest: () => undefined,
    commandManifest: () => undefined,
    catalog: { list: () => [] },
    diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async () => ({ status: "installed", signature: "unknown" }),
    workspaceCwd: () => "project",
    git,
  });
}

test("a Host without repository scopes rejects nested reads instead of reading the project root", async () => {
  let calls = 0;
  const git = {
    repository: async () => { calls++; return repositoryReadModel(); },
    toolchain: async () => ({ git: { available: true }, githubCli: { available: true } }),
  } as unknown as HostGitService;
  const host = facade(git);
  try {
    const scoped = await host.query({ queryName: "git.repository.get", input: { workspaceId, repositoryPath: "packages/inner" } });
    assert.equal(scoped.ok, false);
    if (scoped.ok) return;
    assert.equal(scoped.error.code, "UNAVAILABLE");
    assert.equal(calls, 0);

    const root = await host.query({ queryName: "git.repository.get", input: { workspaceId } });
    assert.equal(root.ok, true);
    assert.equal(calls, 1);
  } finally {
    await host.close();
  }
});

test("a scoped Host receives the repository path", async () => {
  const scopes: GitRepositoryScope[] = [];
  const git = {
    supportsRepositoryScope: true,
    repository: async (input: GitRepositoryScope) => { scopes.push(input); return repositoryReadModel(); },
    toolchain: async () => ({ git: { available: true }, githubCli: { available: true } }),
  } as unknown as HostGitService;
  const host = facade(git);
  try {
    const result = await host.query({ queryName: "git.repository.get", input: { workspaceId, repositoryPath: "packages/inner" } });
    assert.equal(result.ok, true);
    assert.deepEqual(scopes, [{ workspaceId, repositoryPath: "packages/inner" }]);
  } finally {
    await host.close();
  }
});


test("scoped Git commands are rejected on a Host without repository scopes", async () => {
  let executions = 0;
  const git = {
    repository: async () => repositoryReadModel(),
    toolchain: async () => ({ git: { available: true }, githubCli: { available: true } }),
    execute: async () => { executions++; return { operation: "stage", message: "staged" }; },
  } as unknown as HostGitService;
  const host = facade(git);
  try {
    await assert.rejects(
      () => host.command({
        commandName: "git.execute",
        requestId: "req-scoped-execute" as never,
        idempotencyKey: "idem-scoped-execute" as never,
        input: { workspaceId, repositoryPath: "packages/inner", operation: { kind: "stage", paths: ["src/a.ts"] } },
      }),
      (error: { code?: string }) => error.code === "UNAVAILABLE",
    );
    assert.equal(executions, 0);
  } finally {
    await host.close();
  }
});

test("a scoped Host receives the repository path for Git commands", async () => {
  const inputs: Array<{ repositoryPath?: string }> = [];
  const git = {
    supportsRepositoryScope: true,
    repository: async () => repositoryReadModel(),
    toolchain: async () => ({ git: { available: true }, githubCli: { available: true } }),
    execute: async (input: { repositoryPath?: string }) => { inputs.push(input); return { operation: "stage", message: "staged" }; },
  } as unknown as HostGitService;
  const host = facade(git);
  try {
    await host.command({
      commandName: "git.execute",
      requestId: "req-scoped-execute-ok" as never,
      idempotencyKey: "idem-scoped-execute-ok" as never,
      input: { workspaceId, repositoryPath: "packages/inner", operation: { kind: "stage", paths: ["src/a.ts"] } },
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(inputs.map(input => input.repositoryPath), ["packages/inner"]);
  } finally {
    await host.close();
  }
});
