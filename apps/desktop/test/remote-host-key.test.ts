import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inspectionArguments, parseHostKeys, trustSshHostKeys, type SshHostKey } from "../src/remote/host-key.js";

const KEY_BASE64 = "AAAAB3NzaC1yc2EAAAADAQABAAABAQC9xjqNFnfG2GBRVZzpdwiDU0tuyUC+grLYOlVnYqr+q4rJelKAJudQ1VVhxO1lEkaQzv81HAsDY6UD/IdTGEqt0m89zZH8R/ODqmlhB1nR0Ox3QZyjOFrc4wJEV3vWMkIvCl8Tryu/JpYii35l6ZDX8YMGUp/U5ubT1vkzibDK9Bh0JmupXJYPr26GbIAsyWjBK0mqOQb05FHalLTQYjL7v3nvccMHz0oTOkdGndyys1QNgIuWpC5vOrnYiqvAsJdBwIh4WRV35Qtcifc+DhYzvgxrPi2uYQpAgXnWOSWdEJyCnIFUFKgboxsVtreBtWivz/h0Wj9YvunMboh6Pd3l";
const FINGERPRINT = "SHA256:ULgOFhOHGHh3Ak9dFNUgSO30SCw9kz8gDiwSuCBC8XE";
const LINE = `[127.0.0.1]:2222 ssh-rsa ${KEY_BASE64}`;
const KEY: SshHostKey = { host: "[127.0.0.1]:2222", type: "ssh-rsa", fingerprint: FINGERPRINT, line: LINE };
const connection = { host: "example.invalid", user: "omp", port: 2222 };
const controller = new AbortController();

test("parseHostKeys reports the OpenSSH SHA-256 fingerprint and ignores comments, markers and malformed entries", () => {
  const keys = parseHostKeys([
    "# a comment",
    "@revoked * ssh-rsa AAAA",
    "badline",
    "[127.0.0.1]:2222 ssh-rsa " + KEY_BASE64 + " server-comment",
    "[127.0.0.1]:2222 unknown-type " + KEY_BASE64,
    "".padEnd(0),
  ].join("\n"));
  assert.deepEqual(keys, [KEY]);
});

test("inspection overrides strict checking in an isolated known_hosts and keeps real connect flags", () => {
  const args = inspectionArguments(connection, "temp-known-hosts", "empty-global-hosts");
  assert.equal(args.indexOf("PreferredAuthentications=none"), 1);
  assert.equal(args.indexOf("StrictHostKeyChecking=accept-new"), 3);
  assert.deepEqual(args.filter(option => option.startsWith("StrictHostKeyChecking=")), ["StrictHostKeyChecking=accept-new"]);
  assert.deepEqual(args.filter(option => option.startsWith("PreferredAuthentications=")), ["PreferredAuthentications=none"]);
  assert.deepEqual(args.filter(option => option.startsWith("UserKnownHostsFile=")), ["UserKnownHostsFile=temp-known-hosts"]);
  assert.ok(args.includes("GlobalKnownHostsFile=empty-global-hosts"));
  assert.ok(args.includes("BatchMode=yes"));
  assert.equal(args.at(-2), "example.invalid");
  assert.equal(args.at(-1), "true");
});

test("trustSshHostKeys appends confirmed keys once and never replaces a different key", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omp-host-key-test-"));
  try {
    const knownHosts = join(directory, "known_hosts");
    const options = { config: new Map([["userknownhostsfile", knownHosts]]) };
    await trustSshHostKeys(connection, [KEY], controller.signal, options);
    assert.equal(await readFile(knownHosts, "utf8"), `${LINE}\n`);
    await trustSshHostKeys(connection, [KEY], controller.signal, options);
    assert.equal(await readFile(knownHosts, "utf8"), `${LINE}\n`);

    await writeFile(knownHosts, `[127.0.0.1]:2222 ssh-ed25519 AAAAfake\n`, "utf8");
    await assert.rejects(trustSshHostKeys(connection, [KEY], controller.signal, options), /主机密钥已改变|host key has changed/iu);
    assert.equal(await readFile(knownHosts, "utf8"), `[127.0.0.1]:2222 ssh-ed25519 AAAAfake\n`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("trustSshHostKeys refuses malformed key lines before touching known_hosts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omp-host-key-test-"));
  try {
    const knownHosts = join(directory, "known_hosts");
    const options = { config: new Map([["userknownhostsfile", knownHosts]]) };
    await assert.rejects(trustSshHostKeys(connection, [{ ...KEY, line: "host ssh-rsa AAAA\r\nevil" }], controller.signal, options), /格式无效|invalid SSH host key format/iu);
    await assert.rejects(readFile(knownHosts, "utf8"), { code: "ENOENT" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
