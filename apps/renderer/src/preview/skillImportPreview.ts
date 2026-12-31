import type { SkillImportFile } from "@omp-studio/client-contract";

/** Static preview-only sample; never sent to a Host or used outside preview mode. */
export const PREVIEW_SKILL_IMPORT: {
  readonly sourceName: string;
  readonly files: readonly SkillImportFile[];
} = {
  sourceName: "release-checklist",
  files: [
    {
      path: "SKILL.md",
      content: "---\nname: release-checklist\ndescription: Review release artifacts and checklist before tagging\n---\n\n# Release Checklist\n\nVerify signatures, changelog and packaging outputs.",
    },
    { path: "checklist.md", content: "- [ ] changelog\n- [ ] signatures\n- [ ] packages" },
  ],
};
