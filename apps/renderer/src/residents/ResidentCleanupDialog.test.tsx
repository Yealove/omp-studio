import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { ResidentCleanupDialog } from "./ResidentCleanupDialog";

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

describe("ResidentCleanupDialog", () => {
  it("selects idle sessions by time and releases them in preview without Host calls", async () => {
    const client = fakeClient();
    render(<I18nProvider forcedLanguage="en">
      <ResidentCleanupDialog open client={client} preview marks onClose={() => undefined} />
    </I18nProvider>);

    expect(screen.getByText("Optimize conversation list")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: ">= 1 hour" }));
    expect(screen.getByText("3 processes selected")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Stop selected (3)" }));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stop 3" }));

    expect(await screen.findByText("Cleanup finished")).toBeTruthy();
    expect(screen.getByText("Stopped 3")).toBeTruthy();
    expect(screen.queryByText("Optimize conversation list")).toBeNull();
    expect(client.query).not.toHaveBeenCalled();
    expect(client.command).not.toHaveBeenCalled();
  });

  it("shows protected reasons and Chinese copy without releasing protected rows", () => {
    render(<I18nProvider forcedLanguage="zh">
      <ResidentCleanupDialog open client={fakeClient()} preview marks onClose={() => undefined} />
    </I18nProvider>);

    expect(screen.getByText("后台进程管理")).toBeTruthy();
    expect(screen.getByText("当前正在查看")).toBeTruthy();
    const rows = screen.getAllByRole("row");
    const protectedCheckbox = rows.find(row => row.textContent?.includes("重构工作台布局"))?.querySelector("input[type=checkbox]");
    expect((protectedCheckbox as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "停止选中 (0)" })).toBeTruthy();
  });
});
