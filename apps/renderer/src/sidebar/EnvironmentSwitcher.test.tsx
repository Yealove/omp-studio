/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import type { RemoteApi } from "../../../desktop/src/remote/shared";
import { I18nProvider } from "../i18n";
import { ExecutionTargets } from "../workspaces/ExecutionTargets";
import { EnvironmentSwitcher } from "./EnvironmentSwitcher";

vi.mock("../platform", async importOriginal => ({ ...await importOriginal<typeof import("../platform")>(), PLATFORM: "win32" }));
const local = { subscribe: () => () => {}, close: async () => {} } as unknown as StudioClient;
afterEach(() => { cleanup(); globalThis.ompStudioRemote = undefined; localStorage.clear(); });

function bootstrap(): ClientBootstrap {
  return { contractVersion: 2, authority: { authorityId: "authority", authorityEpoch: 1 }, runtime: { status: "unavailable", classification: "unavailable" }, surface: { terminalAttach: false, fileReveal: false, previewInput: false, openExternal: false }, capabilityManifest: { profile: "full-parity-v1", generatedAt: "2026-10-25", hash: "test", capabilities: [] }, commandManifestHash: "test", selected: { workspaceId: "ws" } } as unknown as ClientBootstrap;
}

it("keeps the local row named This computer while a WSL distribution is active", async () => {
  globalThis.ompStudioRemote = {
    list: vi.fn(async () => ({ profiles: [{ id: "wsl", name: "Ubuntu-26.04", host: "", platform: "linux", kind: "wsl" }], statuses: [{ id: "wsl", state: "connected", generation: 1 }], activeId: "wsl" })),
    onChanged: () => () => {}, onEvent: () => () => {}, select: vi.fn(async () => {}), bootstrap: vi.fn(async () => bootstrap()), connect: vi.fn(), save: vi.fn(), disconnect: vi.fn(),
  } as unknown as RemoteApi;
  render(<I18nProvider forcedLanguage="zh"><ExecutionTargets client={local}>{() => <EnvironmentSwitcher />}</ExecutionTargets></I18nProvider>);
  const trigger = await screen.findByRole("button", { name: /切换环境 · WSL · Ubuntu-26\.04/ });
  fireEvent.click(trigger);
  const items = screen.getAllByRole("menuitem");
  expect(items[0]!.textContent).toContain("此计算机");
  expect(items[0]!.textContent).not.toContain("Ubuntu-26.04");
  expect(items[1]!.textContent).toContain("WSL · Ubuntu-26.04");
});
