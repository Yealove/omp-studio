import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type UIEvent as ReactUIEvent,
} from "react";
import { Icon, type IconName } from "../icons";
import { useI18n, type I18nContextValue } from "../i18n";
import type { MarkFractions, MinimapMark, MinimapMarkType } from "./ConversationMinimap";

const MIN_INDICATOR_HEIGHT = 56;
const ROW_HEIGHT = 68;
const DRAG_THRESHOLD = 8;

type MobileFilter = "all" | "user" | "command" | "error" | "key";

type ScrollMetrics = {
  top: number;
  height: number;
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
};

const INITIAL_METRICS: ScrollMetrics = { top: 0, height: 0, scrollTop: 0, clientHeight: 0, scrollHeight: 0 };

const MARK_ICONS: Record<MinimapMarkType, IconName> = {
  user: "message",
  extension: "info",
  advisor: "info",
  assistant: "sparkles",
  error: "alert",
  bash: "terminal",
  file: "file",
  thinking: "clock",
  compact: "compact",
  checkpoint: "check",
};

function matchesFilter(mark: MinimapMark, filter: MobileFilter): boolean {
  if (filter === "all") return true;
  if (filter === "user") return mark.type === "user" || mark.navigationTypes?.includes("user") === true;
  if (filter === "command") return mark.type === "bash" || mark.type === "file";
  if (filter === "error") return mark.type === "error";
  return mark.type === "error" || mark.type === "compact" || mark.type === "checkpoint";
}

function markPreviewText(mark: MinimapMark, t: I18nContextValue["t"]): string {
  if (mark.previewKey !== undefined) return t(mark.previewKey);
  if (mark.previewError === true) return t("conversation.minimapSendFailed", { error: mark.preview });
  return mark.preview || t("conversation.minimapEmptyPreview");
}

function nearestMark(
  marks: readonly MinimapMark[],
  fractions: MarkFractions,
  centerFraction: number,
): MinimapMark | null {
  let best: MinimapMark | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const mark of marks) {
    const fraction = fractions[mark.itemId];
    if (fraction === undefined) continue;
    const distance = Math.abs(fraction - centerFraction);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = mark;
    }
  }
  return best;
}

type ScrubDrag = {
  pointerId: number;
  startY: number;
  grab: number;
  handleHeight: number;
  moved: boolean;
};

export function MobileConversationMinimap({
  marks,
  ticks,
  fractions,
  scrollerRef,
  demo,
  hasError,
  hasUser,
  nextMark,
  onNavigateStart,
  onJumpToLatest,
  jumpTo,
}: {
  marks: readonly MinimapMark[];
  ticks: readonly MinimapMark[];
  fractions: MarkFractions;
  scrollerRef: RefObject<HTMLElement | null>;
  demo: boolean;
  hasError: boolean;
  hasUser: boolean;
  nextMark: (activeItemId: string | null, types: readonly MinimapMarkType[]) => MinimapMark | null;
  onNavigateStart?: (() => void) | undefined;
  onJumpToLatest?: (() => void) | undefined;
  jumpTo: (itemId: string) => void;
}) {
  const { t } = useI18n();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<ScrubDrag | null>(null);
  const cleanupDragRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef(false);
  const marksRef = useRef(marks);
  const fractionsRef = useRef(fractions);
  const [metrics, setMetrics] = useState<ScrollMetrics>(INITIAL_METRICS);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [filter, setFilter] = useState<MobileFilter>("all");
  const [scrubbing, setScrubbing] = useState(false);
  const [scrubMarkId, setScrubMarkId] = useState<string | null>(null);
  const [listScroll, setListScroll] = useState(0);
  const [listViewportHeight, setListViewportHeight] = useState(480);

  useLayoutEffect(() => {
    marksRef.current = marks;
    fractionsRef.current = fractions;
  });

  const syncViewport = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const root = rootRef.current;
    const parent = root?.parentElement ?? null;
    const scrollerRect = scroller.getBoundingClientRect();
    const parentRect = parent?.getBoundingClientRect();
    const height = Math.max(0, scrollerRect.height);
    const top = parentRect ? Math.max(0, scrollerRect.top - parentRect.top) : 0;
    const next: ScrollMetrics = {
      top,
      height,
      scrollTop: scroller.scrollTop,
      clientHeight: scroller.clientHeight,
      scrollHeight: scroller.scrollHeight,
    };
    setMetrics(previous => (
      previous.top === next.top
      && previous.height === next.height
      && previous.scrollTop === next.scrollTop
      && previous.clientHeight === next.clientHeight
      && previous.scrollHeight === next.scrollHeight
        ? previous
        : next
    ));
  }, [scrollerRef]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    let frame: number | null = null;
    const schedule = () => {
      if (frame !== null) return;
      if (typeof requestAnimationFrame !== "function") {
        syncViewport();
        return;
      }
      frame = requestAnimationFrame(() => {
        frame = null;
        syncViewport();
      });
    };
    syncViewport();
    scroller.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const visualViewport = window.visualViewport;
    visualViewport?.addEventListener("resize", schedule);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(schedule);
      observer.observe(scroller);
      const parent = scroller.parentElement ?? rootRef.current?.parentElement;
      if (parent) observer.observe(parent);
      const doc = scroller.querySelector(".convo-doc") ?? scroller.firstElementChild;
      if (doc) observer.observe(doc);
    }
    return () => {
      if (frame !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      visualViewport?.removeEventListener("resize", schedule);
      observer?.disconnect();
    };
  }, [scrollerRef, syncViewport]);

  const canShow = marks.length > 0
    && metrics.clientHeight > 0
    && metrics.scrollHeight > metrics.clientHeight * 1.25;

  useLayoutEffect(() => {
    if (canShow) syncViewport();
  }, [canShow, syncViewport]);

  useEffect(() => {
    syncViewport();
  }, [marks, syncViewport]);

  useEffect(() => () => {
    cleanupDragRef.current?.();
    cleanupDragRef.current = null;
  }, []);

  const progress = metrics.scrollTop <= 0 || metrics.scrollHeight <= metrics.clientHeight
    ? 0
    : Math.min(1, Math.max(0, metrics.scrollTop / Math.max(1, metrics.scrollHeight - metrics.clientHeight)));
  const centerFraction = metrics.scrollHeight > 0
    ? Math.min(1, Math.max(0, (metrics.scrollTop + metrics.clientHeight * 0.5) / metrics.scrollHeight))
    : 0;
  const activeId = useMemo(
    () => nearestMark(marks, fractions, centerFraction)?.itemId ?? null,
    [marks, fractions, centerFraction],
  );
  const filtered = useMemo(() => marks.filter(mark => matchesFilter(mark, filter)), [marks, filter]);
  const scrubMark = scrubMarkId === null ? null : marks.find(mark => mark.itemId === scrubMarkId) ?? null;
  const indicatorHeight = metrics.height > 0
    ? Math.min(
        metrics.height,
        Math.max(MIN_INDICATOR_HEIGHT, (metrics.clientHeight / Math.max(1, metrics.scrollHeight)) * metrics.height),
      )
    : MIN_INDICATOR_HEIGHT;
  const indicatorTop = metrics.height > 0 ? progress * Math.max(0, metrics.height - indicatorHeight) : 0;

  const startIndex = Math.max(0, Math.floor(listScroll / ROW_HEIGHT) - 3);
  const endIndex = Math.min(filtered.length, Math.ceil((listScroll + listViewportHeight) / ROW_HEIGHT) + 3);
  const visibleRows = filtered.slice(startIndex, endIndex);

  const closeSheet = () => {
    setSheetOpen(false);
    handleRef.current?.focus();
  };

  const jumpLatest = () => {
    setSheetOpen(false);
    if (onJumpToLatest) onJumpToLatest();
    else scrollerRef.current?.scrollTo({ top: scrollerRef.current.scrollHeight, behavior: "smooth" });
  };

  const selectMark = (itemId: string) => {
    setSheetOpen(false);
    jumpTo(itemId);
  };

  const jumpNext = (types: readonly MinimapMarkType[]) => {
    const target = nextMark(activeId, types);
    if (target) selectMark(target.itemId);
  };

  const onListScroll = (event: ReactUIEvent<HTMLDivElement>) => {
    setListScroll(event.currentTarget.scrollTop);
  };

  useEffect(() => {
    if (!sheetOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      setSheetOpen(false);
      handleRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sheetOpen]);

  useEffect(() => {
    if (!sheetOpen) return;
    const list = listRef.current;
    if (!list) return;
    const height = list.clientHeight || 480;
    setListViewportHeight(height);
    const index = filtered.findIndex(mark => mark.itemId === activeId);
    const target = index >= 0 ? Math.max(0, index * ROW_HEIGHT - height / 2 + ROW_HEIGHT / 2) : 0;
    list.scrollTop = target;
    setListScroll(target);
    // Only re-center when the sheet or filter opens; streaming updates must not yank the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetOpen, filter]);

  const beginScrub = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const scroller = scrollerRef.current;
    const root = rootRef.current;
    const handle = handleRef.current;
    if (!scroller || !root || !handle) return;
    cleanupDragRef.current?.();
    suppressClickRef.current = false;
    const handleRect = handle.getBoundingClientRect();
    const handleHeight = handleRect.height > 0 ? handleRect.height : MIN_INDICATOR_HEIGHT;
    const grab = handleRect.height > 0 ? event.clientY - handleRect.top : handleHeight / 2;
    const drag: ScrubDrag = { pointerId: event.pointerId, startY: event.clientY, grab, handleHeight, moved: false };
    let frame: number | null = null;
    let pendingY = event.clientY;

    const apply = (clientY: number) => {
      const currentScroller = scrollerRef.current;
      const currentRoot = rootRef.current;
      if (!currentScroller || !currentRoot) return;
      const rect = currentRoot.getBoundingClientRect();
      const height = rect.height || metrics.height || currentScroller.clientHeight;
      if (height <= 0) return;
      const span = Math.max(1, height - drag.handleHeight);
      const top = Math.min(span, Math.max(0, clientY - rect.top - drag.grab));
      const ratio = top / span;
      const maxScroll = Math.max(0, currentScroller.scrollHeight - currentScroller.clientHeight);
      currentScroller.scrollTop = ratio * maxScroll;
      syncViewport();
      const nextCenter = currentScroller.scrollHeight > 0
        ? (currentScroller.scrollTop + currentScroller.clientHeight * 0.5) / currentScroller.scrollHeight
        : 0;
      setScrubMarkId(nearestMark(marksRef.current, fractionsRef.current, nextCenter)?.itemId ?? null);
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      if (frame !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
      frame = null;
      dragRef.current = null;
      cleanupDragRef.current = null;
      if (handle.hasPointerCapture?.(drag.pointerId)) handle.releasePointerCapture(drag.pointerId);
    };
    const flush = () => {
      frame = null;
      if (drag.moved) apply(pendingY);
    };
    const schedule = () => {
      if (frame !== null) return;
      if (typeof requestAnimationFrame !== "function") {
        flush();
        return;
      }
      frame = requestAnimationFrame(flush);
    };
    const onMove = (moveEvent: PointerEvent) => {
      if (dragRef.current !== drag) return;
      if (moveEvent.pointerId !== undefined && drag.pointerId !== undefined && moveEvent.pointerId !== drag.pointerId) return;
      if (!drag.moved && Math.abs(moveEvent.clientY - drag.startY) > DRAG_THRESHOLD) {
        drag.moved = true;
        setScrubbing(true);
        onNavigateStart?.();
      }
      if (!drag.moved) return;
      pendingY = moveEvent.clientY;
      schedule();
    };
    const finish = (upEvent: PointerEvent) => {
      if (dragRef.current !== drag) return;
      if (!drag.moved) {
        cleanup();
        return;
      }
      pendingY = upEvent.clientY;
      if (frame !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
      frame = null;
      apply(pendingY);
      suppressClickRef.current = true;
      window.setTimeout(() => { suppressClickRef.current = false; }, 0);
      cleanup();
      setScrubbing(false);
      setScrubMarkId(null);
    };
    const onUp = (upEvent: PointerEvent) => finish(upEvent);
    const onCancel = () => {
      if (dragRef.current !== drag) return;
      cleanup();
      if (drag.moved) {
        suppressClickRef.current = true;
        window.setTimeout(() => { suppressClickRef.current = false; }, 0);
      }
      setScrubbing(false);
      setScrubMarkId(null);
    };

    dragRef.current = drag;
    cleanupDragRef.current = cleanup;
    try {
      handle.setPointerCapture?.(event.pointerId);
    } catch {
      /* Synthetic pointer events in tests have no active pointer to capture. */
    }
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  if (!canShow && !sheetOpen) return null;

  return (
    <div
      ref={rootRef}
      className={`mobile-minimap${scrubbing ? " is-scrubbing" : ""}`}
      data-testid="mobile-minimap"
      style={metrics.height > 0 ? { top: metrics.top, height: metrics.height } : undefined}
    >
      <div className="mobile-mm-rail" aria-hidden="true">
        {ticks.map(mark => {
          const fraction = fractions[mark.itemId];
          if (fraction === undefined) return null;
          return (
            <span
              key={mark.itemId}
              className={`mobile-mm-tick ${mark.type}${mark.itemId === activeId ? " active" : ""}`}
              style={{ top: `${(Math.min(0.985, Math.max(0.015, fraction)) * 100).toFixed(2)}%` }}
            />
          );
        })}
      </div>
      <button
        ref={handleRef}
        type="button"
        className="mobile-mm-handle"
        style={metrics.height > 0 ? { top: indicatorTop, height: indicatorHeight } : { top: 0, height: MIN_INDICATOR_HEIGHT }}
        aria-label={t("conversation.minimapMobileOpen")}
        aria-haspopup="dialog"
        aria-expanded={sheetOpen}
        data-tip={t("conversation.minimapMobileHandleHint")}
        onPointerDown={beginScrub}
        onClick={(event) => {
          if (suppressClickRef.current) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          setSheetOpen(true);
        }}
      >
        <span className="mobile-mm-handle-bar" aria-hidden="true" />
      </button>
      {scrubbing && scrubMark ? (
        <div className="mobile-mm-preview" aria-hidden="true" style={{ top: `${(progress * 100).toFixed(2)}%` }}>
          <div className="mobile-mm-preview-title">
            #{String(scrubMark.turn).padStart(2, "0")} · {t(scrubMark.labelKey)}
            {demo ? <span className="mobile-mm-demo">{t("conversation.minimapDemo")}</span> : null}
          </div>
          <div className="mobile-mm-preview-text">{markPreviewText(scrubMark, t)}</div>
        </div>
      ) : null}
      {sheetOpen ? (
        <>
          <button
            type="button"
            className="mobile-mm-backdrop"
            aria-label={t("conversation.minimapMobileClose")}
            onClick={closeSheet}
          />
          <section
            className="mobile-mm-sheet"
            role="dialog"
            aria-modal="true"
            aria-label={t("conversation.minimapMobileTitle")}
          >
            <div className="mobile-mm-grip" aria-hidden="true" />
            <header className="mobile-mm-sheet-head">
              <h2>{t("conversation.minimapMobileTitle")}</h2>
              <button
                type="button"
                className="mobile-mm-close"
                aria-label={t("conversation.minimapMobileClose")}
                onClick={closeSheet}
              >
                <Icon name="x" extra="sm" />
              </button>
            </header>
            <div className="mobile-mm-actions">
              <button type="button" className="mobile-mm-action" onClick={jumpLatest}>
                <Icon name="arrow-d" extra="sm" />
                <span>{t("conversation.scrollToBottom")}</span>
              </button>
              <button
                type="button"
                className="mobile-mm-action"
                disabled={!hasUser}
                onClick={() => jumpNext(["user"])}
              >
                <Icon name="message" extra="sm" />
                <span>{t("conversation.minimapJumpNextUser")}</span>
              </button>
              <button
                type="button"
                className="mobile-mm-action"
                disabled={!hasError}
                onClick={() => jumpNext(["error"])}
              >
                <Icon name="alert" extra="sm" />
                <span>{t("conversation.minimapJumpNextError")}</span>
              </button>
            </div>
            <div className="mobile-mm-filters" role="group" aria-label={t("conversation.minimapFilterEvents")}>
              {([
                ["all", "conversation.minimapMobileAll"],
                ["user", "conversation.minimapMobileFilterUser"],
                ["command", "conversation.minimapMobileFilterCommand"],
                ["error", "conversation.minimapMobileFilterError"],
                ["key", "conversation.minimapMobileFilterKey"],
              ] as const).map(([value, key]) => (
                <button
                  key={value}
                  type="button"
                  className={`mobile-mm-filter${filter === value ? " is-active" : ""}`}
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                >
                  {t(key)}
                </button>
              ))}
            </div>
            <div className="mobile-mm-list-wrap">
              <div
                ref={listRef}
                className="mobile-mm-list"
                aria-label={t("conversation.minimapMobileTitle")}
                onScroll={onListScroll}
              >
                {filtered.length === 0 ? (
                  <div className="mobile-mm-empty">{t("conversation.minimapMobileNoEvents")}</div>
                ) : (
                  <div style={{ position: "relative", height: filtered.length * ROW_HEIGHT }}>
                    {visibleRows.map((mark, offset) => {
                      const index = startIndex + offset;
                      const current = mark.itemId === activeId;
                      return (
                        <button
                          key={mark.itemId}
                          type="button"
                          className={`mobile-mm-row${current ? " is-current" : ""}`}
                          data-mm-item={mark.itemId}
                          aria-current={current ? "true" : undefined}
                          style={{ top: index * ROW_HEIGHT, height: ROW_HEIGHT }}
                          onClick={() => selectMark(mark.itemId)}
                        >
                          <span className={`mobile-mm-row-icon ${mark.type}`} aria-hidden="true">
                            <Icon name={MARK_ICONS[mark.type]} extra="sm" />
                          </span>
                          <span className="mobile-mm-row-main">
                            <span className="mobile-mm-row-head">
                              <span className="mobile-mm-row-title">
                                #{String(mark.turn).padStart(2, "0")} · {t(mark.labelKey)}
                              </span>
                              {current ? (
                                <span className="mobile-mm-current">{t("conversation.minimapMobileCurrent")}</span>
                              ) : null}
                              {demo ? <span className="mobile-mm-demo">{t("conversation.minimapDemo")}</span> : null}
                            </span>
                            <span className="mobile-mm-row-preview">{markPreviewText(mark, t)}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
}
