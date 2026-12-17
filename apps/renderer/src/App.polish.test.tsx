import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { __resetAppSettingsForTests } from "./settings/appSettings";
import { host, mount, closeConversationTestClients } from "./test/conversationHost";
vi.setConfig({ testTimeout: 15_000 });

afterEach(async () => {
  cleanup();
  window.dispatchEvent(new Event("pagehide"));
  await closeConversationTestClients();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  __resetAppSettingsForTests(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const POLISH = {
  enabled: true,
  model: { provider: "test", id: "chosen" },
  systemPrompt: "Polish prompt",
  defaultSystemPrompt: "Polish prompt",
  systemPromptOverridden: false,
  runtimeSupported: true,
  models: [{ provider: "test", providerName: "Test", id: "chosen", name: "Chosen", selector: "test/chosen", available: true }],
} as const;

async function waitForPolishConfig(h: ReturnType<typeof host>) {
  await waitFor(() => expect(h.polishReads).toBeGreaterThan(0));
  await act(async () => { await Promise.resolve(); });
}

async function typeDraft(text: string) {
  const editor = document.querySelector<HTMLElement>('.chip-composer-editor[contenteditable="true"]')!;
  editor.textContent = text;
  fireEvent.input(editor);
  return editor;
}

async function clickPolish() {
  const button = await screen.findByRole("button", { name: "Polish draft" });
  await act(async () => { fireEvent.click(button); });
}

describe("manual AI polish", () => {
  it("does not run polish or block sending automatically", async () => {
    const h = host();
    h.setPolish(POLISH, { status: "polished", text: "Should not be used" });
    await mount(h.client);
    await waitForPolishConfig(h);
    const editor = await typeDraft("fix it");
    await act(async () => { fireEvent.keyDown(editor, { key: "Enter" }); });
    await waitFor(() => expect(h.calls.some(call => call.name === "core.prompt")).toBe(true));
    expect(h.calls.some(call => call.name === "composer.polish.run")).toBe(false);
    expect(h.calls.find(call => call.name === "core.prompt")?.input).toMatchObject({ text: "fix it" });
    expect(screen.queryByRole("dialog", { name: "AI polish" })).toBeNull();
  });

  it("shows the polished result and replaces the draft only after the user applies it", async () => {
    const h = host();
    h.setPolish(POLISH, { status: "polished", text: "Fix serializeDoc in src/composer/serialize.ts.", reason: "Target made explicit." });
    await mount(h.client);
    await waitForPolishConfig(h);
    const editor = await typeDraft("fix it");
    await clickPolish();
    const dialog = await screen.findByRole("dialog", { name: "AI polish" });
    expect(within(dialog).getByText("fix it")).toBeTruthy();
    expect(within(dialog).getByText("Fix serializeDoc in src/composer/serialize.ts.")).toBeTruthy();
    expect(h.calls.some(call => call.name === "core.prompt")).toBe(false);
    expect(h.calls.some(call => call.name === "composer.polish.run")).toBe(true);
    expect(editor.textContent).toBe("fix it");
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply polish" }));
    await waitFor(() => expect(editor.textContent).toBe("Fix serializeDoc in src/composer/serialize.ts."));
    expect(h.calls.some(call => call.name === "core.prompt")).toBe(false);
    await act(async () => { fireEvent.keyDown(editor, { key: "Enter" }); });
    await waitFor(() => expect(h.calls.some(call => call.name === "core.prompt")).toBe(true));
    expect(h.calls.find(call => call.name === "core.prompt")?.input).toMatchObject({ text: "Fix serializeDoc in src/composer/serialize.ts." });
  });

  it("keeps the original draft when the user cancels", async () => {
    const h = host();
    h.setPolish(POLISH, { status: "polished", text: "Rewritten" });
    await mount(h.client);
    await waitForPolishConfig(h);
    const editor = await typeDraft("change it");
    await clickPolish();
    const dialog = await screen.findByRole("dialog", { name: "AI polish" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "AI polish" })).toBeNull());
    expect(editor.textContent).toBe("change it");
    expect(h.calls.some(call => call.name === "core.prompt")).toBe(false);
  });

  it("reports an unchanged draft without opening the review dialog", async () => {
    const h = host();
    h.setPolish(POLISH, { status: "unchanged", reason: "Already clear." });
    await mount(h.client);
    await waitForPolishConfig(h);
    await typeDraft("fix serializeDoc in src/composer/serialize.ts");
    await clickPolish();
    await waitFor(() => expect(h.calls.some(call => call.name === "composer.polish.run")).toBe(true));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "AI polish" })).toBeNull());
  });
});
