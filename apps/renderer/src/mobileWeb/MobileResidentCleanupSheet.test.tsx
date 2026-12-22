import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { MobileResidentCleanupSheet } from "./MobileResidentCleanupSheet";

afterEach(cleanup);

function fakeClient(): StudioClient {
  return {
    query: vi.fn(async () => { throw new Error("preview must not query the Host"); }),
    command: vi.fn(async () => { throw new Error("preview must not command the Host"); }),
    bootstrap: vi.fn(),
    subscribe: vi.fn(),
    close: vi.fn(),
  } as unknown as StudioClient;
}

describe("MobileResidentCleanupSheet", () => {
  it("selects idle sessions by time and releases them in preview without Host calls", async () => {
    const client = fakeClient();
    render(<I18nProvider forcedLanguage="en"><MobileResidentCleanupSheet
      open
      client={client}
      preview
      marks
      writable
      currentSessionId="preview-session-0"
      onClose={() => undefined}
      onOpenSettings={() => undefined}
    /></I18nProvider>);

    expect(screen.getByText("Optimize conversation list")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: ">= 1 hour" }));
    expect(screen.getByText(/3 selected/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Stop selected" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop 3" }));

    expect(await screen.findByText("Cleanup finished")).toBeTruthy();
    expect(screen.queryByText("Optimize conversation list")).toBeNull();
    expect(client.query).not.toHaveBeenCalled();
    expect(client.command).not.toHaveBeenCalled();
  });

  it("stays read-only without Host control and protects the current session", () => {
    render(<I18nProvider forcedLanguage="zh"><MobileResidentCleanupSheet
      open
      client={fakeClient()}
      preview
      marks
      writable={false}
      currentSessionId="preview-session-0"
      onClose={() => undefined}
      onOpenSettings={() => undefined}
    /></I18nProvider>);

    expect(screen.getByText("接管此设备后可管理后台进程")).toBeTruthy();
    expect(screen.getByRole("button", { name: "停止选中" })).toHaveProperty("disabled", true);
    const rows = screen.getAllByRole("checkbox");
    expect(rows.every(input => (input as HTMLInputElement).disabled)).toBe(true);
  });
});
