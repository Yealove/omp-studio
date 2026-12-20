import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import type { SessionTelemetrySnapshot } from "@omp-studio/studio-protocol";
import { getPreviewAccountStatus } from "../preview/accountsPreview";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { I18nProvider } from "../i18n";
import { MobileUsageSheet } from "./MobileUsageSheet";

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  window.history.replaceState(null, "", "/");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
  localStorage.clear();
});

const telemetry: SessionTelemetrySnapshot = {
  sessionId: "session" as SessionTelemetrySnapshot["sessionId"], capturedAt: "2026-11-02T06:00:00Z", context: null,
  tokens: { input: 1000, output: 200, reasoning: 50, cacheRead: 3000, cacheWrite: 400, total: 4600, cost: 0.12 },
  servedModel: "anthropic/claude-sonnet", requestedModel: "anthropic/claude-sonnet",
};

it("renders the embedded token panel inside a mobile sheet and keeps its actions", () => {
  const onClose = vi.fn(), onOpenCounter = vi.fn(), onManageAccounts = vi.fn();
  render(<PreviewModeProvider><I18nProvider forcedLanguage="en"><MobileUsageSheet
    kind="tokens"
    telemetry={telemetry}
    view={undefined}
    onClose={onClose}
    onOpenCounter={onOpenCounter}
    onManageAccounts={onManageAccounts}
  /></I18nProvider></PreviewModeProvider>);
  const dialog = screen.getByRole("dialog", { name: "Token usage" });
  expect(within(dialog).getByText("4.6k")).toBeTruthy();
  expect(within(dialog).queryByRole("button", { name: "Close usage details" })).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Offline token counter" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(onOpenCounter).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
});

it("shows preview plan quotas and opens account management", () => {
  window.history.replaceState(null, "", "/?preview=1&marks=on");
  const onManageAccounts = vi.fn();
  render(<PreviewModeProvider><I18nProvider forcedLanguage="en"><MobileUsageSheet
    kind="plan"
    telemetry={null}
    view={undefined}
    onClose={() => {}}
    onOpenCounter={() => {}}
    onManageAccounts={onManageAccounts}
  /></I18nProvider></PreviewModeProvider>);
  const dialog = screen.getByRole("dialog", { name: "Plan usage" });
  expect(within(dialog).getByText("Demo")).toBeTruthy();
  expect(within(dialog).getByText("Max 20x")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Accounts, quotas and saved resets" }));
  expect(onManageAccounts).toHaveBeenCalledOnce();
});

it("prefers account status details and refreshes only when asked", async () => {
  const status = { ...getPreviewAccountStatus(false), refreshedAt: Date.now() };
  const commands: Record<string, unknown> = {};
  let sequence = 0;
  const client = {
    command: vi.fn(async () => {
      const requestId = String(++sequence);
      commands[requestId] = { status: "completed", result: { result: status } };
      return { requestId };
    }),
    getState: () => ({ commands }),
    subscribe: () => () => {},
  } as unknown as StudioClient;
  const capabilities = { capabilities: ["accounts.status", "accounts.status.details"].map(id => ({ id, grade: "stable" })) } as ClientBootstrap["capabilityManifest"];
  render(<PreviewModeProvider><I18nProvider forcedLanguage="en"><MobileUsageSheet
    kind="plan"
    telemetry={null}
    view={undefined}
    client={client}
    capabilities={capabilities}
    onClose={() => {}}
    onOpenCounter={() => {}}
    onManageAccounts={() => {}}
  /></I18nProvider></PreviewModeProvider>);
  expect(await screen.findByText("Max 20x")).toBeTruthy();
  expect(client.command).toHaveBeenCalledWith("accounts.status.details", { refresh: false });
  fireEvent.click(screen.getByRole("button", { name: "Refresh quotas" }));
  await waitFor(() => expect(client.command).toHaveBeenCalledWith("accounts.status.details", { refresh: true }));
});

it("reports unavailable plan usage honestly instead of fabricating quotas", () => {
  const client = { command: vi.fn(), getState: () => ({ commands: {} }), subscribe: () => () => {} } as unknown as StudioClient;
  const onManageAccounts = vi.fn();
  render(<PreviewModeProvider><I18nProvider forcedLanguage="en"><MobileUsageSheet
    kind="plan"
    telemetry={null}
    view={undefined}
    client={client}
    capabilities={{ capabilities: [] } as unknown as ClientBootstrap["capabilityManifest"]}
    onClose={() => {}}
    onOpenCounter={() => {}}
    onManageAccounts={onManageAccounts}
  /></I18nProvider></PreviewModeProvider>);
  expect(screen.getByText("This Runtime does not report plan usage")).toBeTruthy();
  expect(client.command).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Accounts, quotas and saved resets" }));
  expect(onManageAccounts).toHaveBeenCalledOnce();
});
