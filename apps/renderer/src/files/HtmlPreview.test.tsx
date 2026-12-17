import { createRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { HtmlPreview } from "./HtmlPreview";
import type { HtmlPreviewController } from "./useHtmlPreview";

afterEach(() => { cleanup(); });

function controller(overrides: Partial<HtmlPreviewController> = {}): HtmlPreviewController {
  return {
    frameRef: createRef<HTMLIFrameElement>(),
    url: "omp-html://run/index.html",
    loading: false,
    error: "",
    diagnostics: [],
    clearDiagnostics: vi.fn(),
    autoRefresh: true,
    setAutoRefresh: vi.fn(),
    zoom: 100,
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
    resetZoom: vi.fn(),
    viewport: "responsive",
    setViewport: vi.fn(),
    hasScripts: true,
    scriptsEnabled: false,
    needsPermission: true,
    workspaceTrusted: false,
    allowOnce: vi.fn(),
    trustWorkspace: vi.fn(),
    untrustWorkspace: vi.fn(),
    run: vi.fn(),
    ...overrides,
  };
}

it("shows static content without script permission and wires permission actions", () => {
  const value = controller();
  render(<I18nProvider forcedLanguage="zh"><HtmlPreview controller={value} preview={false} zh /></I18nProvider>);
  const frame = screen.getByTitle("HTML 预览");
  expect(frame.getAttribute("sandbox")).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "运行一次" }));
  fireEvent.click(screen.getByRole("button", { name: "信任此工作区" }));
  expect(value.allowOnce).toHaveBeenCalledTimes(1);
  expect(value.trustWorkspace).toHaveBeenCalledTimes(1);
});

it("allows scripts only in the sandbox branch and exposes diagnostics navigation", () => {
  const onLocate = vi.fn();
  const value = controller({
    scriptsEnabled: true,
    needsPermission: false,
    diagnostics: [{ kind: "error", message: "ReferenceError: chart is not defined", line: 12 }],
  });
  render(<I18nProvider forcedLanguage="en"><HtmlPreview controller={value} preview={false} zh={false} onLocate={onLocate} /></I18nProvider>);
  expect(screen.getByTitle("HTML preview").getAttribute("sandbox")).toBe("allow-scripts");
  expect(screen.queryByRole("button", { name: "Run once" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Go to source" }));
  expect(onLocate).toHaveBeenCalledWith(12);
});

it("renders the local interactive demo in preview mode", () => {
  render(<I18nProvider forcedLanguage="zh"><HtmlPreview controller={controller()} preview zh /></I18nProvider>);
  expect(screen.getByRole("heading", { name: "直接在文件窗口中运行网页" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "点击测试交互" }));
  expect(screen.getByText("已点击 1 次")).toBeTruthy();
});
