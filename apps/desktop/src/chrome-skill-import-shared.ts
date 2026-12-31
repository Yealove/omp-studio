import type { SkillImportFile } from "@omp-studio/client-contract";

export const CHROME_SKILL_IMPORT_CHANNEL = "omp-studio:desktop:skill-import";

export type SkillImportDesktopResult =
  | { ok: true; cancelled: boolean; sourceName?: string; files?: readonly SkillImportFile[] }
  | { ok: false; message: string };

export interface SkillImportDesktopApi {
  importSkill(): Promise<SkillImportDesktopResult>;
}
