import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { QuickSendButtons } from "./QuickSendButtons";

vi.stubGlobal("ResizeObserver", class {
  observe() {}
  unobserve() {}
  disconnect() {}
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("folds overflowing mobile quick-send buttons behind an expand toggle and sends from the popover", () => {
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(240);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(120);
  const onSend = vi.fn();
  render(<QuickSendButtons phrases={["继续", "确认"]} ready label="快捷发送" unavailableLabel="不可用" expandLabel="展开" collapseLabel="收起" collapsed onSend={onSend} />);

  const toggle = screen.getByRole("button", { name: "展开" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);

  expect(screen.getByRole("button", { name: "收起" }).getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "快捷发送: 确认" }));
  expect(onSend).toHaveBeenCalledWith("确认");
  expect(screen.getByRole("button", { name: "展开" }).getAttribute("aria-expanded")).toBe("false");
});

it("keeps all desktop quick-send buttons inline without a fold toggle", () => {
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(240);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(120);
  render(<QuickSendButtons phrases={["继续", "确认"]} ready={false} label="快捷发送" unavailableLabel="不可用" expandLabel="展开" collapseLabel="收起" collapsed={false} onSend={() => {}} />);

  expect(screen.getAllByRole("button")).toHaveLength(2);
  expect((screen.getByRole("button", { name: "快捷发送: 继续" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole("button", { name: "展开" })).toBeNull();
});

it("keeps control-blocked buttons clickable so the click can explain the missing takeover", () => {
  const onSend = vi.fn();
  render(<QuickSendButtons phrases={["继续"]} ready={false} label="快捷发送" unavailableLabel="未接管工作台" expandLabel="展开" collapseLabel="收起" collapsed={false} controlBlocked onSend={onSend} />);
  const button = screen.getByRole("button", { name: "快捷发送: 继续" }) as HTMLButtonElement;
  expect(button.disabled).toBe(false);
  expect(button.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(button);
  expect(onSend).toHaveBeenCalledWith("继续");
});

it("shows the expand icon on mobile whenever multiple phrases exist, even before overflow", () => {
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(120);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(120);
  render(<QuickSendButtons phrases={["继续", "确认"]} ready label="快捷发送" unavailableLabel="不可用" expandLabel="展开" collapseLabel="收起" collapsed onSend={() => {}} />);

  expect(screen.getByRole("button", { name: "展开" })).toBeTruthy();
});

it("compacts desktop quick-send buttons only when editor text overlaps them", () => {
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(40);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(32);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const width = this.classList?.contains("composer-quick-sends") ? 40 : 0;
    return { left: 120 - width, top: 0, right: 120, bottom: 32, width, height: width ? 32 : 0, x: 120 - width, y: 0, toJSON() {} } as DOMRect;
  });
  let textRect = { left: 0, top: 0, right: 50, bottom: 20, width: 50, height: 20, x: 0, y: 0, toJSON() {} } as DOMRect;
  const original = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [textRect] as unknown as DOMRectList });
  try {
    const props = { ready: true, label: "快捷发送", unavailableLabel: "不可用", expandLabel: "展开", collapseLabel: "收起", collapsed: false, onSend: () => {} };
    const { rerender } = render(<div className="composer"><div className="chip-composer-editor">Hi</div><QuickSendButtons {...props} phrases={["继续"]} /></div>);
    expect(document.querySelector(".composer-quick-sends")?.classList.contains("is-compact")).toBe(false);

    textRect = { ...textRect, right: 90, width: 90 };
    rerender(<div className="composer"><div className="chip-composer-editor">A line long enough to run under the buttons</div><QuickSendButtons {...props} phrases={["继续", "确认"]} /></div>);
    expect(document.querySelector(".composer-quick-sends")?.classList.contains("is-compact")).toBe(true);
  } finally {
    if (original) Object.defineProperty(Range.prototype, "getClientRects", original);
    else delete (Range.prototype as { getClientRects?: unknown }).getClientRects;
  }
});
