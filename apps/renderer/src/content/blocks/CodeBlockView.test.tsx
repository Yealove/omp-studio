import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import { ContentView } from "../ContentView";

const previewBackend = vi.hoisted(() => ({
  openHtmlPreview: vi.fn(async () => ({ id: "snippet", url: "omp-html://snippet/snippet.html" })),
  releaseHtmlPreview: vi.fn(async () => {}),
}));
vi.mock("../../files/htmlPreviewBackend", () => previewBackend);

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("preserves exact code and wrap/fold state through language and theme switches", async () => {
  const code = Array.from({ length: 45 }, (_, i) => "const x" + i + " = 1;").join("\n");
  const text = '```tsx file="src/My View.tsx"\n' + code + '\n```';
  const view = (language: "en" | "zh") => <I18nProvider forcedLanguage={language}><ContentView text={text} /></I18nProvider>;
  const mounted = render(view("zh"));
  const pre = mounted.container.querySelector("pre")!;
  expect(screen.getByText("src/My View.tsx")).toBeTruthy();
  expect(pre.closest(".is-folded")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "自动折行" }));
  fireEvent.click(screen.getByText("展开全部 45 行"));
  mounted.rerender(view("en"));
  expect(pre.closest(".is-folded")).toBeNull();
  expect(pre.closest(".is-wrapped")).toBeTruthy();
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(code));
  mounted.rerender(view("zh"));
  expect(mounted.container.querySelector("pre")).toBe(pre);
  expect(screen.getByRole("button", { name: "收起代码" })).toBeTruthy();
});

it("opens an isolated HTML preview by default with scripts enabled, then releases it when switched to source", async () => {
  previewBackend.openHtmlPreview.mockClear();
  previewBackend.releaseHtmlPreview.mockClear();
  const html = '<button onclick="alert(1)">Run</button>';
  const view = render(<I18nProvider forcedLanguage="en"><ContentView text={"```html\n" + html + "\n```"} /></I18nProvider>);
  await waitFor(() => expect(previewBackend.openHtmlPreview).toHaveBeenCalledWith({ kind: "content", html, scriptsEnabled: true }, false));
  await waitFor(() => expect(view.container.querySelector("iframe")).toBeTruthy());
  await waitFor(() => expect(view.container.querySelector("iframe")?.getAttribute("sandbox")).toBe("allow-scripts"));
  expect(screen.queryByRole("button", { name: "Run scripts" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Source" }));
  await waitFor(() => expect(previewBackend.releaseHtmlPreview).toHaveBeenCalled());
  expect(view.container.querySelector("iframe")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Preview HTML" }));
  await waitFor(() => expect(previewBackend.openHtmlPreview).toHaveBeenCalledTimes(2));
});

it("offers HTML preview in user and model messages but not in tool output", () => {
  const text = "```html\n<p>x</p>\n```";
  const view = (preset: "user-message" | "tool-output") => {
    const mounted = render(<I18nProvider forcedLanguage="en"><ContentView preset={preset} text={text} /></I18nProvider>);
    const found = mounted.container.querySelector(".md-html-preview") !== null;
    mounted.unmount();
    return found;
  };
  expect(view("user-message")).toBe(true);
  expect(view("tool-output")).toBe(false);
});

it("expands the HTML preview fullscreen and closes it with Escape", async () => {
  previewBackend.openHtmlPreview.mockClear();
  const view = render(<I18nProvider forcedLanguage="en"><ContentView text={"```html\n<p>Fullscreen</p>\n```"} /></I18nProvider>);
  await waitFor(() => expect(view.container.querySelector("iframe")).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Fullscreen preview" }));
  const block = view.container.querySelector(".md-code")!;
  expect(block.classList.contains("is-fullscreen")).toBe(true);
  expect(block.getAttribute("role")).toBe("dialog");
  fireEvent.keyDown(window, { key: "Escape" });
  expect(block.classList.contains("is-fullscreen")).toBe(false);
  expect(screen.getByRole("button", { name: "Fullscreen preview" })).toBeTruthy();
});

it("uses the demo HTML preview in preview mode without opening a Host preview", () => {
  previewBackend.openHtmlPreview.mockClear();
  const view = render(<I18nProvider forcedLanguage="en"><ContentView preset="demo-preview" text={"```html\n<p>x</p>\n```"} /></I18nProvider>);
  expect(view.container.querySelector(".html-demo-page")).toBeTruthy();
  expect(previewBackend.openHtmlPreview).not.toHaveBeenCalled();
});

it("does not offer an HTML preview while the block is still streaming", () => {
  const view = render(<I18nProvider forcedLanguage="en"><ContentView text={"```html\n<p>x</p>\n```"} streaming /></I18nProvider>);
  expect(view.container.querySelector("pre")?.textContent).toContain("<p>x</p>");
  expect(view.container.querySelector(".md-html-preview")).toBeNull();
});

it("shows line-level diff tones even if colour computation is unavailable", () => {
  const code = "@@ -1 +1 @@\n-old\n+new";
  const view = render(<ContentView text={"```diff\n" + code + "\n```"} />);
  expect(view.container.querySelector(".md-diff-line.hunk")?.textContent).toContain("@@");
  expect(view.container.querySelector(".md-diff-line.add")?.textContent).toBe("+new\n");
  expect(view.container.querySelector(".md-diff-line.del")?.textContent).toBe("-old\n");
  expect(view.container.querySelector("pre")?.textContent).toBe(code + "\n");
});

it("falls back to readable SVG source without mounting an unsafe image or an error notice", async () => {
  const code = '<svg><image href="https://example.org/image"/></svg>';
  const view = render(<ContentView text={"```svg\n" + code + "\n```"} />);
  await waitFor(() => expect(view.container.querySelector("pre")?.textContent).toBe(code + "\n"));
  expect(view.container.querySelector("img,[role=alert]")).toBeNull();
});

it("copies Markdown or tab-separated cells without taking the chart controls", async () => {
  const text = "| item | status |\n|:---|---:|\n| **one** | no |\n| two | yes |";
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  render(<ContentView text={text} />);
  fireEvent.click(screen.getByRole("button", { name: "复制 Markdown 表格" }));
  fireEvent.click(screen.getByRole("button", { name: "复制制表符分隔的数据" }));
  await waitFor(() => expect(writeText.mock.calls).toEqual([[text], ["item\tstatus\none\tno\ntwo\tyes"]]));
});
