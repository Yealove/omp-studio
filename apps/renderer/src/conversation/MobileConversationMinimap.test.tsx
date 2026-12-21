import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useRef, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TimelineRow } from "./conversationViewModel";
import {
  ConversationMinimap,
  deriveMinimapMarks,
  pickNextMark,
  spaceMinimapMarks,
  type MarkFractions,
  type MinimapMark,
} from "./ConversationMinimap";
import { MobileConversationMinimap } from "./MobileConversationMinimap";

vi.mock("../mobileWeb/MobileWeb", () => ({
  useMobileWeb: () => true,
  MobileWebProvider: ({ children }: { children: ReactNode }) => children,
}));

const ROWS: TimelineRow[] = [
  { type: "user", itemId: "u1", createdAt: "t1", text: "第一个问题" },
  {
    type: "assistant",
    itemId: "a1",
    createdAt: "t2",
    segments: [{
      type: "batch",
      key: "b1",
      tools: [{ toolCallId: "c1", toolName: "Bash", arguments: { command: "npm test" }, status: "succeeded" }],
    }],
    status: "completed",
  },
  { type: "user", itemId: "u2", createdAt: "t3", text: "第二个问题" },
  { type: "assistant", itemId: "a2", createdAt: "t4", segments: [], status: "error" },
];

function fractionsFor(marks: readonly MinimapMark[]): MarkFractions {
  return Object.fromEntries(marks.map((mark, index) => [mark.itemId, (index + 1) / (marks.length + 1)]));
}

function installGeometry(element: HTMLElement, scrollHeight: number, clientHeight: number): void {
  Object.defineProperty(element, "scrollHeight", { configurable: true, get: () => scrollHeight });
  Object.defineProperty(element, "clientHeight", { configurable: true, get: () => clientHeight });
  Object.defineProperty(element, "scrollTop", { configurable: true, writable: true, value: 0 });
  element.getBoundingClientRect = () => ({
    top: 0, bottom: clientHeight, left: 0, right: 0, height: clientHeight, width: 320, x: 0, y: 0, toJSON: () => ({}),
  }) as DOMRect;
}

function MobileHarness({
  rows = ROWS,
  scrollHeight = 1200,
  clientHeight = 400,
  jumpTo,
  onNavigateStart,
  onJumpToLatest,
}: {
  rows?: readonly TimelineRow[];
  scrollHeight?: number;
  clientHeight?: number;
  jumpTo: (itemId: string) => void;
  onNavigateStart?: () => void;
  onJumpToLatest?: () => void;
}) {
  const scrollerRef = useRef<HTMLElement | null>(null);
  const marks = deriveMinimapMarks(rows, true);
  const fractions = fractionsFor(marks);
  return (
    <div>
      <div
        data-testid="scroller"
        ref={(element) => {
          scrollerRef.current = element;
          if (element) installGeometry(element, scrollHeight, clientHeight);
        }}
      >
        <div className="convo-doc">
          {rows.map((row) => "itemId" in row ? <div key={row.itemId} data-item-id={row.itemId} className="ev" /> : null)}
        </div>
      </div>
      <MobileConversationMinimap
        marks={marks}
        ticks={spaceMinimapMarks(marks, fractions)}
        fractions={fractions}
        scrollerRef={scrollerRef}
        demo={false}
        hasError={marks.some(mark => mark.type === "error")}
        hasUser={marks.some(mark => mark.type === "user" || mark.navigationTypes?.includes("user") === true)}
        nextMark={(activeId, types) => pickNextMark(marks, activeId, types)}
        onNavigateStart={onNavigateStart}
        onJumpToLatest={onJumpToLatest}
        jumpTo={jumpTo}
      />
    </div>
  );
}

describe("MobileConversationMinimap", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows a touch handle for long transcripts and hides it for short ones", async () => {
    const jumpTo = vi.fn();
    const first = render(<MobileHarness jumpTo={jumpTo} />);
    expect(await screen.findByRole("button", { name: "打开对话时间线" })).toBeTruthy();
    expect(screen.getByTestId("mobile-minimap")).toBeTruthy();
    first.unmount();

    render(<MobileHarness jumpTo={jumpTo} scrollHeight={400} clientHeight={400} />);
    await act(async () => { await new Promise<void>(resolve => setTimeout(resolve, 0)); });
    expect(screen.queryByRole("button", { name: "打开对话时间线" })).toBeNull();
  });

  it("opens the timeline sheet, filters commands, and jumps from a row", async () => {
    const jumpTo = vi.fn();
    render(<MobileHarness jumpTo={jumpTo} />);
    fireEvent.click(await screen.findByRole("button", { name: "打开对话时间线" }));
    const dialog = await screen.findByRole("dialog", { name: "对话时间线" });
    expect(within(dialog).getByText("第一个问题")).toBeTruthy();
    expect(within(dialog).getByText(/命令执行/)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "命令" }));
    expect(within(dialog).queryByText("第一个问题")).toBeNull();
    const commandRow = within(dialog).getByText(/命令执行/).closest("button")!;
    fireEvent.click(commandRow);
    expect(jumpTo).toHaveBeenCalledWith("a1");
    expect(screen.queryByRole("dialog", { name: "对话时间线" })).toBeNull();
  });

  it("jumps to the next error from the sheet actions", async () => {
    const jumpTo = vi.fn();
    render(<MobileHarness jumpTo={jumpTo} />);
    fireEvent.click(await screen.findByRole("button", { name: "打开对话时间线" }));
    const dialog = await screen.findByRole("dialog", { name: "对话时间线" });
    fireEvent.click(within(dialog).getByRole("button", { name: "跳到下一个错误" }));
    expect(jumpTo).toHaveBeenCalledWith("a2");
  });

  it("drags the handle to scrub without opening the sheet", async () => {
    const jumpTo = vi.fn();
    const onNavigateStart = vi.fn();
    render(<MobileHarness jumpTo={jumpTo} onNavigateStart={onNavigateStart} />);
    const handle = await screen.findByRole("button", { name: "打开对话时间线" });
    const root = screen.getByTestId("mobile-minimap");
    root.getBoundingClientRect = () => ({
      top: 0, bottom: 400, left: 0, right: 44, height: 400, width: 44, x: 0, y: 0, toJSON: () => ({}),
    }) as DOMRect;
    const scroller = screen.getByTestId("scroller");
    const pointer = (type: string, clientY: number) =>
      Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientY }), { pointerId: 1 });
    fireEvent(handle, pointer("pointerdown", 22));
    fireEvent(window, pointer("pointermove", 222));
    fireEvent(window, pointer("pointerup", 222));
    expect(onNavigateStart).toHaveBeenCalled();
    expect(scroller.scrollTop).toBeGreaterThan(0);
    expect(screen.queryByRole("dialog", { name: "对话时间线" })).toBeNull();
    expect(jumpTo).not.toHaveBeenCalled();
  });

  it("renders the mobile variant instead of the desktop rail in mobile Web", async () => {
    const Harness = () => {
      const scrollerRef = useRef<HTMLElement | null>(null);
      return (
        <div>
          <div
            data-testid="scroller"
            ref={(element) => {
              scrollerRef.current = element;
              if (element) installGeometry(element, 1200, 400);
            }}
          >
            <div className="convo-doc">
              {ROWS.map((row) => "itemId" in row ? <div key={row.itemId} data-item-id={row.itemId} className="ev" /> : null)}
            </div>
          </div>
          <ConversationMinimap rows={ROWS} scrollerRef={scrollerRef} />
        </div>
      );
    };
    render(<Harness />);
    expect(await screen.findByTestId("mobile-minimap")).toBeTruthy();
    expect(document.querySelector(".minimap")).toBeNull();
  });
});
