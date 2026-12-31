import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerSkillImportIpc } from "../src/chrome-skill-import.js";
import { CHROME_SKILL_IMPORT_CHANNEL } from "../src/chrome-skill-import-shared.js";
import type { TerminalIpcMain } from "../src/terminal-ipc.js";

test("reads a chosen skill folder and skips symlinks and dot files", async () => {
  const root = await mkdtemp(join(tmpdir(), "studio-skill-import-"));
  try {
    const skillDir = join(root, "release-notes");
    await mkdir(join(skillDir, "references"), { recursive: true });
    await writeFile(join(skillDir, "SKILL.md"), "---\nname: release-notes\ndescription: Notes\n---\n", "utf8");
    await writeFile(join(skillDir, "references", "steps.md"), "Step 1", "utf8");
    await writeFile(join(skillDir, ".hidden"), "secret", "utf8");
    await symlink(join(skillDir, "references", "steps.md"), join(skillDir, "link.md"));

    const handlers = new Map<string, (event: { sender: unknown }) => Promise<unknown>>();
    const ipcMain = {
      handle(channel: string, listener: (event: { sender: unknown }) => Promise<unknown>) { handlers.set(channel, listener); },
      removeHandler(channel: string) { handlers.delete(channel); },
    };
    let picked: string | undefined = skillDir;
    const dispose = registerSkillImportIpc({
      ipcMain: ipcMain as unknown as TerminalIpcMain,
      isTrustedSender: () => true,
      showOpenDialog: async () => picked,
    });
    const handler = handlers.get(CHROME_SKILL_IMPORT_CHANNEL)!;
    const event = { sender: { isDestroyed: () => false } };
    const result = await handler(event) as { ok: boolean; cancelled: boolean; sourceName?: string; files?: readonly { path: string }[] };
    assert.equal(result.ok, true);
    assert.equal(result.cancelled, false);
    assert.equal(result.sourceName, "release-notes");
    assert.deepEqual(result.files?.map(file => file.path), ["SKILL.md", "references/steps.md"]);

    picked = join(skillDir, "references", "steps.md");
    const invalid = await handler(event) as { ok: boolean; message?: string };
    assert.equal(invalid.ok, false);
    assert.match(invalid.message ?? "", /SKILL\.md/u);
    dispose.dispose();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
