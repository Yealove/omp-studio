import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { SkillImportDialog } from "./SkillImportDialog";

const originalUrl = location.href;
afterEach(() => {
  cleanup();
  history.replaceState(null, "", originalUrl);
  globalThis.ompStudioChrome = undefined;
});

const SKILL_MD = "---\nname: release-notes\ndescription: Draft release notes\n---\n\nBody\n";

function fixture() {
  const receipts: Record<string, unknown> = {};
  const command = vi.fn(async () => {
    const requestId = String(Object.keys(receipts).length);
    receipts[requestId] = { status: "completed", result: { result: { applied: true } } };
    return { requestId };
  });
  const client = { command, getState: () => ({ commands: receipts }), subscribe: () => () => {} } as unknown as StudioClient;
  return { client, command };
}

it("picks local files, asks for overwrite on same-name conflict and sends skills.import", async () => {
  const { client, command } = fixture();
  const onImported = vi.fn();
  globalThis.ompStudioChrome = {
    importSkill: vi.fn(async () => ({ ok: true as const, cancelled: false, sourceName: "folder", files: [{ path: "SKILL.md", content: SKILL_MD }] })),
  } as unknown as typeof globalThis.ompStudioChrome;
  render(<I18nProvider forcedLanguage="zh"><SkillImportDialog client={client}
    existingNames={["release-notes"]} onImported={onImported} onClose={() => {}} /></I18nProvider>);

  fireEvent.click(screen.getByRole("button", { name: "选择本机文件…" }));
  expect(await screen.findByText("已存在同名 Skill「release-notes」")).toBeTruthy();
  expect((screen.getByRole("button", { name: "导入" }) as HTMLButtonElement).disabled).toBe(true);

  fireEvent.click(screen.getByLabelText("覆盖同名 Skill"));
  fireEvent.click(screen.getByRole("button", { name: "导入" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("skills.import", {
    sourceName: "folder",
    files: [{ path: "SKILL.md", content: SKILL_MD }],
    enabled: true,
    overwrite: true,
  }));
  expect(onImported).toHaveBeenCalledWith("release-notes");
});

it("loads the preview fixture locally without calling Host or showing demo marks when marks=off", async () => {
  history.replaceState(null, "", "/?preview=1&marks=off");
  const { client, command } = fixture();
  const onImported = vi.fn();
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider>
    <SkillImportDialog client={client} existingNames={[]} onImported={onImported} onClose={() => {}} />
  </PreviewModeProvider></I18nProvider>);

  fireEvent.click(screen.getByRole("button", { name: "Choose local file…" }));
  expect(await screen.findByText("release-checklist")).toBeTruthy();
  expect(screen.queryByText("Demo")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Import" }));
  expect(onImported).toHaveBeenCalledWith("release-checklist");
  expect(command).not.toHaveBeenCalled();
});
