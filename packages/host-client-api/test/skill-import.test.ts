import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";

import { createOmpExtensibilityService } from "../src/omp-extensibility-adapter.js";

const SKILL_MD = "---\nname: release-notes\ndescription: Draft release notes\n---\n\n# Release Notes\n";

async function setup() {
  const home = await mkdtemp(join(tmpdir(), "omp-skill-import-"));
  const cwd = join(home, "project");
  await mkdir(cwd);
  const service = createOmpExtensibilityService({ home, cwd });
  return { home, cwd, service, dispose: () => rm(home, { recursive: true, force: true }) };
}

describe("skills.import", () => {
  test("writes SKILL.md and auxiliary files into the user skills root and reflects in skills.get", async () => {
    const { home, service, dispose } = await setup();
    try {
      const result = await service.importSkill!({
        sourceName: "fallback",
        files: [{ path: "SKILL.md", content: SKILL_MD }, { path: "notes/steps.md", content: "Step 1" }],
        enabled: true,
      });
      assert.equal(result.applied, true);
      const dir = join(home, ".omp", "agent", "skills", "release-notes");
      assert.equal(await readFile(join(dir, "SKILL.md"), "utf8"), SKILL_MD.replace("description: Draft release notes\n", "description: Draft release notes\nenabled: true\n"));
      assert.equal(await readFile(join(dir, "notes", "steps.md"), "utf8"), "Step 1");
      const inventory = await service.get();
      const imported = inventory.skills.find(skill => skill.name === "release-notes");
      assert.equal(imported?.enabled, true);
      assert.equal(imported?.scope, "global");
    } finally {
      await dispose();
    }
  });

  test("writes enabled: false when imported disabled and reflects in skills.get", async () => {
    const { home, service, dispose } = await setup();
    try {
      await service.importSkill!({ files: [{ path: "SKILL.md", content: SKILL_MD }], enabled: false });
      const content = await readFile(join(home, ".omp", "agent", "skills", "release-notes", "SKILL.md"), "utf8");
      assert.match(content, /^enabled: false$/m);
      assert.equal((await service.get()).skills.find(skill => skill.name === "release-notes")?.enabled, false);
    } finally {
      await dispose();
    }
  });

  test("refuses same-name overwrite until confirmed", async () => {
    const { service, dispose } = await setup();
    try {
      await service.importSkill!({ files: [{ path: "SKILL.md", content: SKILL_MD }], enabled: true });
      await assert.rejects(
        async () => await service.importSkill!({ files: [{ path: "SKILL.md", content: SKILL_MD.replace("Draft", "Updated") }], enabled: true }),
        (error: { code?: string }) => error.code === "INVALID_ARGUMENT",
      );
      const written = await service.importSkill!({ files: [{ path: "SKILL.md", content: SKILL_MD.replace("Draft", "Updated") }], enabled: true, overwrite: true });
      assert.equal(written.applied, true);
      const inventory = await service.get();
      assert.equal(inventory.skills.find(skill => skill.name === "release-notes")?.desc, "Updated release notes");
    } finally {
      await dispose();
    }
  });

  test("rejects traversal, missing frontmatter, missing description and oversized payloads", async () => {
    const { service, dispose } = await setup();
    try {
      const bad = [
        { files: [{ path: "../escape.md", content: "x" }], enabled: true },
        { files: [{ path: "SKILL.md", content: "# No frontmatter" }], enabled: true },
        { files: [{ path: "SKILL.md", content: "---\nname: no-desc\n---\n" }], enabled: true },
        { files: [{ path: "SKILL.md", content: SKILL_MD }, { path: "big.txt", content: "x".repeat(256 * 1024 + 1) }], enabled: true },
      ];
      for (const input of bad) {
        await assert.rejects(
          async () => await service.importSkill!(input as never),
          (error: { code?: string }) => error.code === "INVALID_ARGUMENT",
        );
      }
    } finally {
      await dispose();
    }
  });
});
