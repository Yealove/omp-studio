import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  containerProfile,
  containerUserFrom,
  dockerExecArgs,
  dockerExecCommand,
  parseContainerInspect,
  parseContainerList,
} from "../src/remote/containers.js";
import { containerFailure } from "../src/remote/errors.js";
import { RemoteConnectionManager } from "../src/remote/manager.js";
import { detectRemoteEnvironment } from "../src/remote/probe.js";

const ID = "a".repeat(64);

test("Docker ps JSON exposes running containers and devcontainer labels", () => {
  const output = [
    JSON.stringify({ ID, Names: "studio-dev", Image: "ubuntu:24.04", Status: "Up 2 hours", Labels: "devcontainer.local_folder=/src,devcontainer.config_file=/src/.devcontainer/devcontainer.json" }),
    JSON.stringify({ ID: "b".repeat(64), Names: "scratch", Image: "alpine", Status: "Up 1 minute", Labels: "" }),
  ].join("\n");
  assert.deepEqual(parseContainerList(output), [
    { id: ID, name: "studio-dev", image: "ubuntu:24.04", status: "Up 2 hours", devcontainer: true },
    { id: "b".repeat(64), name: "scratch", image: "alpine", status: "Up 1 minute", devcontainer: false },
  ]);
});

test("container inspect prefers the devcontainer remote user and workspace hint", () => {
  const inspect = parseContainerInspect({
    Id: ID,
    Name: "/studio-dev",
    Config: { Image: "ubuntu:24.04", User: "", Labels: { "devcontainer.metadata": JSON.stringify([{ remoteUser: "vscode", workspaceFolder: "/workspaces/project" }]) } },
    State: { Running: true },
    Mounts: [],
  });
  assert.equal(inspect.name, "studio-dev");
  assert.equal(inspect.workspaceHint, "/workspaces/project");
  assert.equal(containerUserFrom(inspect), "vscode");
  const profile = containerProfile(inspect, { kind: "wsl", distro: "Ubuntu-24.04" }, { id: `container-${ID}`, name: "old", host: "old", networkMode: "local-only", installationApproved: true });
  assert.equal(profile.id, `container-${ID}`);
  assert.equal(profile.kind, "container");
  assert.equal(profile.containerId, ID);
  assert.equal(profile.containerUser, "vscode");
  assert.equal(profile.dockerDistro, "Ubuntu-24.04");
  assert.equal(profile.networkMode, "local-only");
  assert.equal(profile.installationApproved, true);
  assert.equal(profile.lastDirectory, "/workspaces/project");
});

test("container inspect falls back to Config.User and a bind mount destination", () => {
  const inspect = parseContainerInspect({
    Id: ID,
    Name: "/node-app",
    Config: { Image: "node:24", User: "node", Labels: {} },
    State: { Running: true },
    Mounts: [{ Type: "bind", Source: "C:\\src", Destination: "/workspaces/app" }],
  });
  assert.equal(containerUserFrom(inspect), "node");
  assert.equal(inspect.workspaceHint, "/workspaces/app");
});

test("docker exec keeps the control path non-TTY and preserves the base64 payload", () => {
  const profile = { containerId: ID, containerUser: "vscode" };
  const command = "echo '中文 $HOME'";
  const args = dockerExecArgs(profile, command);
  assert.deepEqual(args.slice(0, 6), ["exec", "-i", "-u", "vscode", ID, "/bin/sh"]);
  assert.equal(args.at(-1), Buffer.from(command).toString("base64"));
  assert.ok(dockerExecArgs(profile, command, true).includes("-it"));
  assert.deepEqual(dockerExecArgs({ containerId: ID, containerUser: "root" }, command).slice(0, 5), ["exec", "-i", "-u", "root", ID]);
  assert.deepEqual(dockerExecArgs({ containerId: ID }, command).slice(0, 4), ["exec", "-i", ID, "/bin/sh"]);
  assert.match(dockerExecCommand(profile, command), /^'docker' 'exec' '-i' '-u' 'vscode'/u);
});

test("container failures distinguish Docker availability from missing containers", () => {
  assert.equal(containerFailure("", { code: "ENOENT" }).connectionCode, "configuration");
  assert.match(containerFailure("Cannot connect to the Docker daemon", undefined, 1).message, /Docker/iu);
  assert.match(containerFailure("Error: No such container: abc", undefined, 1).message, /容器不存在|container does not exist/iu);
});

test("container failures name the missing command and keep raw stderr out of the UI message", () => {
  const failure = containerFailure('oci runtime exec failed: exec failed: unable to start container process: exec: "tar": executable file not found in $PATH: unknown', undefined, 126);
  assert.equal(failure.connectionCode, "environment");
  assert.match(failure.message, /tar/u);
  assert.match(failure.message, /Host log|Host 日志/u);
  assert.match(failure.diagnostics ?? "", /exec: "tar"/u);
  assert.doesNotMatch(failure.message, /oci runtime exec failed|\$PATH/u);

  const shell = containerFailure("sh: 1: sha256sum: not found", undefined, 127);
  assert.equal(shell.connectionCode, "environment");
  assert.match(shell.message, /sha256sum/u);

  const user = containerFailure("unable to find user vscode: no matching entries in passwd file", undefined, 126);
  assert.equal(user.connectionCode, "environment");
  assert.match(user.message, /vscode/u);

  // A Node CLI ENOENT names the file it could not open; never report it as a missing shell.
  const missingFile = containerFailure("ENOENT: no such file or directory, open '/root/.local/share/omp-studio/remote/state/remote-endpoint.json'", undefined, 1);
  assert.equal(missingFile.connectionCode, "environment");
  assert.match(missingFile.message, /remote-endpoint\.json/u);
  assert.doesNotMatch(missingFile.message, /\/bin\/sh/u);
});

test("container probe requires Linux and rejects musl images", async () => {
  const posix = [
    "__OMP_PROBE__", "Linux", "x86_64", "/home/vscode", "", "/usr/bin/tar", "", "musl libc (x86_64)", "Version 1.2.5", "Filesystem 1024-blocks Used Available Capacity Mounted on",
  ].join("\n");
  await assert.rejects(detectRemoteEnvironment({ kind: "container", host: "studio-dev", containerId: ID }, undefined, undefined, async () => posix), /musl/iu);
  const calls: string[] = [];
  await assert.rejects(detectRemoteEnvironment({ kind: "container", host: "studio-dev", containerId: ID }, undefined, undefined, async (_profile, command) => {
    calls.push(command);
    return "__OMP_PROBE__\nDarwin\nx86_64";
  }), /Linux/iu);
  assert.equal(calls.length, 1);
  assert.ok(!calls[0]?.includes("powershell.exe"));
});

test("container profiles survive restart without running Docker", async t => {
  const root = await mkdtemp(join(tmpdir(), "omp-container-profiles-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "connections.json");
  const manager = new RemoteConnectionManager(path, root);
  const profile = await manager.save({ kind: "container", containerId: ID, containerName: "studio-dev", containerUser: "vscode", name: "studio-dev", host: "studio-dev" });
  const [loaded] = (await new RemoteConnectionManager(path, root).list()).profiles;
  assert.equal(loaded?.id, profile.id);
  assert.equal(loaded?.containerId, ID);
  assert.equal(loaded?.containerUser, "vscode");
  assert.equal(loaded?.kind, "container");
});
