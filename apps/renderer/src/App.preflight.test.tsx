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

const PREFLIGHT = {
  enabled: true,
  model: { provider: "test", id: "chosen" },
  runtimeSupported: true,
  models: [{ provider: "test", providerName: "Test", id: "chosen", name: "Chosen", selector: "test/chosen", available: true }],
} as const;

async function sendDraft(h: ReturnType<typeof host>, text: string) {
  await waitFor(() => expect(h.preflightReads).toBeGreaterThan(0));
  await act(async () => { await Promise.resolve(); });
  const editor = document.querySelector<HTMLElement>('.chip-composer-editor[contenteditable="true"]')!;
  editor.textContent = text;
  fireEvent.input(editor);
  await act(async () => { fireEvent.keyDown(editor, { key: "Enter" }); });
}

describe("send-time preflight", () => {
  it("holds a send for confirmation and sends the suggested text only after the user chooses", async () => {
    const h = host();
    h.setPreflight(PREFLIGHT, {
      status: "needs_context",
      reason: "The target file is missing.",
      suggestedText: "Fix serializeDoc in src/composer/serialize.ts.",
    });
    await mount(h.client);
    await sendDraft(h, "fix it");
    const dialog = await screen.findByRole("dialog", { name: "Pre-send check" });
    expect(h.calls.some(call => call.name === "core.prompt")).toBe(false);
    expect(within(dialog).getByText("fix it")).toBeTruthy();
    expect(within(dialog).getByText("Fix serializeDoc in src/composer/serialize.ts.")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Use supplement & send" }));
    await waitFor(() => expect(h.calls.some(call => call.name === "core.prompt")).toBe(true));
    expect(h.calls.find(call => call.name === "core.prompt")?.input).toMatchObject({
      text: "Fix serializeDoc in src/composer/serialize.ts.",
    });
  });

  it("lets the user send the original text without rewriting it", async () => {
    const h = host();
    h.setPreflight(PREFLIGHT, { status: "needs_context", reason: "Ambiguous.", suggestedText: "Rewrite" });
    await mount(h.client);
    await sendDraft(h, "change it");
    const dialog = await screen.findByRole("dialog", { name: "Pre-send check" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Send original" }));
    await waitFor(() => expect(h.calls.some(call => call.name === "core.prompt")).toBe(true));
    expect(h.calls.find(call => call.name === "core.prompt")?.input).toMatchObject({ text: "change it" });
  });

  it("sends directly when the preflight model reports the draft as clear", async () => {
    const h = host();
    h.setPreflight(PREFLIGHT, { status: "clear" });
    await mount(h.client);
    await sendDraft(h, "fix serializeDoc in src/composer/serialize.ts");
    await waitFor(() => expect(h.calls.some(call => call.name === "core.prompt")).toBe(true));
    expect(screen.queryByRole("dialog", { name: "Pre-send check" })).toBeNull();
  });
});
