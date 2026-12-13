import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { WebPasswordRateLimited, WebPasswordStore } from "../src/web/password.js";

test("web password hashes, persists and clears", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "web-password-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "password.json");
  const store = new WebPasswordStore(path);
  await store.load();
  assert.equal(store.configured, false);
  assert.equal(await store.verify("anything"), false);

  await assert.rejects(() => store.set("short"), /8–256|8-256/);
  await store.set("correct horse");
  assert.equal(store.configured, true);
  assert.equal(await store.verify("correct horse"), true);
  assert.equal(await store.verify("wrong"), false);

  const reloaded = new WebPasswordStore(path);
  await reloaded.load();
  assert.equal(reloaded.configured, true);
  assert.equal(await reloaded.verify("correct horse"), true);

  await store.set(null);
  assert.equal(store.configured, false);
  assert.equal(await store.verify("correct horse"), false);
});

test("web password attempts back off per source", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "web-password-rate-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new WebPasswordStore(join(directory, "password.json"));
  await store.load();
  await store.set("correct horse");
  assert.equal(await store.verify("wrong", "192.0.2.1"), false);
  await assert.rejects(
    () => store.verify("correct horse", "192.0.2.1"),
    (error) => error instanceof WebPasswordRateLimited && error.retryAfterMs > 0,
  );
  assert.equal(await store.verify("correct horse", "192.0.2.2"), true);
});
