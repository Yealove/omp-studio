import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { MobileWebChrome } from "./MobileWebChrome";

vi.mock("../dock/DockContext", () => ({
  useDock: () => ({
    definitions: [],
    store: { dispatch: vi.fn(), openIn: vi.fn() },
    preferences: { locked: false },
  }),
}));
vi.mock("../workspaces/ExecutionTargetPicker", () => ({ ExecutionTargetPicker: () => null }));

afterEach(cleanup);

it("offers token usage, plan usage and usage statistics from the More sheet", () => {
  const onOpenTokenUsage = vi.fn();
  const onOpenPlanUsage = vi.fn();
  const onRoute = vi.fn();
  render(<I18nProvider forcedLanguage="zh"><MobileWebChrome
    title="会话"
    status={undefined}
    sidebarOpen={false}
    panelOpen={false}
    onClosePanel={() => {}}
    onOpenBottom={() => {}}
    pageOpen={false}
    onOpenPalette={() => {}}
    onRoute={onRoute}
    onToggleTheme={() => {}}
    theme="dark"
    pureChat={false}
    onOpenTokenUsage={onOpenTokenUsage}
    onOpenPlanUsage={onOpenPlanUsage}
  /></I18nProvider>);
  const openMore = () => fireEvent.click(screen.getByRole("button", { name: "更多" }));

  openMore();
  expect(screen.getByText("用量")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Token 用量" }));
  expect(onOpenTokenUsage).toHaveBeenCalledOnce();

  openMore();
  fireEvent.click(screen.getByRole("button", { name: "套餐用量" }));
  expect(onOpenPlanUsage).toHaveBeenCalledOnce();

  openMore();
  fireEvent.click(screen.getByRole("button", { name: "用量统计" }));
  expect(onRoute).toHaveBeenCalledWith("statistics");
});
