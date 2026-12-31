import { lstat, readFile, readdir } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import type { SkillImportFile } from "@omp-studio/client-contract";
import type { TerminalIpcMain, TerminalSender } from "./terminal-ipc.js";
import { CHROME_SKILL_IMPORT_CHANNEL, type SkillImportDesktopResult } from "./chrome-skill-import-shared.js";
import { desktopText } from "./desktop-language-shared.js";

const MAX_FILES = 32;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024;
const MAX_DEPTH = 4;

async function collectSkillFiles(root: string): Promise<readonly SkillImportFile[]> {
  const skillPath = join(root, "SKILL.md");
  const stat = await lstat(skillPath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE_BYTES) {
    throw new Error(desktopText("SKILL.md 无效或超过 256 KiB。", "SKILL.md is invalid or larger than 256 KiB."));
  }
  const files: SkillImportFile[] = [{ path: "SKILL.md", content: await readFile(skillPath, "utf8") }];
  let total = Buffer.byteLength(files[0]!.content, "utf8");

  const walk = async (directory: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH) return;
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "SKILL.md") continue;
      if (files.length >= MAX_FILES) return;
      const full = join(directory, entry.name);
      const item = await lstat(full);
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory()) {
        await walk(full, depth + 1);
      } else if (item.isFile() && item.size <= MAX_FILE_BYTES) {
        const content = await readFile(full, "utf8");
        if (content.includes("\0")) continue;
        const bytes = Buffer.byteLength(content, "utf8");
        if (total + bytes > MAX_TOTAL_BYTES) continue;
        total += bytes;
        files.push({ path: relative(root, full).split(sep).join("/"), content });
      }
    }
  };
  await walk(root, 1);
  return files;
}

export function registerSkillImportIpc(options: {
  ipcMain: TerminalIpcMain;
  isTrustedSender(sender: TerminalSender): boolean;
  showOpenDialog(sender: TerminalSender): Promise<string | undefined>;
}): { dispose(): void } {
  options.ipcMain.handle(CHROME_SKILL_IMPORT_CHANNEL, async (event): Promise<SkillImportDesktopResult> => {
    if (event.sender.isDestroyed() || !options.isTrustedSender(event.sender)) throw new Error("Untrusted skill import request");
    try {
      const selected = await options.showOpenDialog(event.sender);
      if (!selected) return { ok: true, cancelled: true };
      const stat = await lstat(selected);
      const root = stat.isDirectory() ? selected : stat.isFile() ? dirname(selected) : undefined;
      if (root === undefined || (stat.isFile() && basename(selected) !== "SKILL.md")) {
        return { ok: false, message: desktopText("请选择 SKILL.md 文件或包含 SKILL.md 的技能目录。", "Choose a SKILL.md file or a skill folder containing SKILL.md.") };
      }
      const files = await collectSkillFiles(root);
      return { ok: true, cancelled: false, sourceName: basename(root), files };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : desktopText("读取所选技能失败。", "Could not read the selected skill.") };
    }
  });
  return { dispose: () => options.ipcMain.removeHandler(CHROME_SKILL_IMPORT_CHANNEL) };
}
