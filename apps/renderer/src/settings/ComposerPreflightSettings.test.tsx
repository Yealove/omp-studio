import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComposerPreflightSettings as Settings, StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { ComposerPreflightSettings } from "./ComposerPreflightSettings";

afterEach(() => { cleanup(); localStorage.clear(); });

const SETTINGS: Settings = {
  enabled: false,
  runtimeSupported: true,
  models: [
    { provider: "openai", providerName: "OpenAI", id: "gpt-4.1-mini", name: "GPT-4.1 mini", selector: "openai/gpt-4.1-mini", available: true },
  ],
};

it("preview toggle stays local and never calls Host", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const command = vi.fn();
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider switchEnabled>
    <ComposerPreflightSettings client={{ command } as unknown as StudioClient} />
  </PreviewModeProvider></I18nProvider>);
  const checkbox = await screen.findByRole("checkbox") as HTMLInputElement;
  expect(checkbox.checked).toBe(true);
  fireEvent.click(checkbox);
  expect(checkbox.checked).toBe(false);
  expect(command).not.toHaveBeenCalled();
});

it("real toggle and model selection persist through the Host", async () => {
  const calls: Array<{ name: string; input: unknown }> = [];
  let stored: Settings = SETTINGS;
  let receiptListener: ((event: unknown) => void) | undefined;
  const client = {
    query: async (name: string) => {
      if (name === "composer.preflight.get") return { ...stored };
      throw new Error(`unexpected query ${name}`);
    },
    command: async (name: string, input: { enabled: boolean; model?: { provider: string; id: string } | null }) => {
      calls.push({ name, input });
      const next: Settings = {
        ...stored,
        enabled: input.enabled,
      };
      if (input.model === null) {
        delete (next as { model?: unknown }).model;
      } else if (input.model !== undefined) {
        (next as { model?: unknown }).model = input.model;
      }
      stored = next;
      const requestId = "preflight-set-1";
      setTimeout(() => receiptListener?.({
        kind: "command.receipt",
        receipt: { requestId, commandName: name, status: "completed", result: stored, observedAt: new Date().toISOString() },
      }), 0);
      return { commandName: name, requestId, status: "accepted", acceptedAt: new Date().toISOString() };
    },
    subscribe: (_scope: unknown, listener: (event: unknown) => void) => {
      receiptListener = listener;
      return () => { receiptListener = undefined; };
    },
  } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider switchEnabled>
    <ComposerPreflightSettings client={client} />
  </PreviewModeProvider></I18nProvider>);
  const checkbox = await screen.findByRole("checkbox");
  fireEvent.click(checkbox);
  await waitFor(() => expect(calls.some(call => call.name === "composer.preflight.set")).toBe(true));
  await waitFor(() => expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true));
  fireEvent.click(await screen.findByRole("combobox", { name: "Preflight model" }));
  fireEvent.click(await screen.findByRole("option", { name: /GPT-4\.1 mini/ }));
  await waitFor(() => expect(calls.some(call => call.name === "composer.preflight.set" && (call.input as { model?: unknown }).model !== undefined)).toBe(true));
  expect(calls.at(-1)?.input).toMatchObject({ enabled: true, model: { provider: "openai", id: "gpt-4.1-mini" } });
});
