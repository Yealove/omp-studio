import { useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../icons";

interface QuickSendButtonsProps {
  phrases: string[];
  ready: boolean;
  label: string;
  unavailableLabel: string;
  expandLabel: string;
  collapseLabel: string;
  /** Mobile reading bar: float inside the collapsed input, folding overflow behind a toggle. */
  collapsed: boolean;
  /** Keep buttons clickable without workbench control so the click can explain why it cannot send. */
  controlBlocked?: boolean;
  onSend: (phrase: string) => void;
}

function textOverlaps(root: HTMLElement, row: HTMLElement, editor: HTMLElement): boolean {
  const style = getComputedStyle(root);
  if (style.display === "none") return false;
  const bounds = root.getBoundingClientRect();
  if (bounds.width <= 0 || bounds.height <= 0) return false;
  // Normal (unscaled) footprint: compact scales from the top-right corner, so
  // right/top stay put while scrollWidth/scrollHeight keep the layout size.
  const right = bounds.right;
  const top = bounds.top;
  const left = right - (row.scrollWidth || bounds.width);
  const bottom = top + (row.scrollHeight || bounds.height);
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (!node.data.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    if (typeof range.getClientRects !== "function") return false;
    for (const rect of Array.from(range.getClientRects())) {
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (rect.left < right - 1 && rect.right > left + 1 && rect.top < bottom - 1 && rect.bottom > top + 1) return true;
    }
  }
  return false;
}

export function QuickSendButtons({ phrases, ready, label, unavailableLabel, expandLabel, collapseLabel, collapsed, controlBlocked = false, onSend }: QuickSendButtonsProps) {
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const [textUnder, setTextUnder] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!collapsed) {
      setExpanded(false);
      setOverflow(false);
      return;
    }
    if (expanded) return;
    const row = rowRef.current;
    if (!row) return;
    const measure = () => {
      if (row.scrollWidth > row.clientWidth + 1) {
        setOverflow(true);
        return;
      }
      const bounds = row.getBoundingClientRect();
      const first = row.firstElementChild?.getBoundingClientRect();
      const last = row.lastElementChild?.getBoundingClientRect();
      setOverflow(Boolean(bounds.width > 0 && first && last && (first.left < bounds.left - 1 || last.right > bounds.right + 1)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, [collapsed, expanded, phrases]);

  useLayoutEffect(() => {
    if (collapsed) {
      setTextUnder(false);
      return;
    }
    const root = rootRef.current;
    const row = rowRef.current;
    const composer = root?.closest(".composer");
    const editor = composer?.querySelector<HTMLElement>(".chip-composer-editor");
    if (!root || !row || !composer || !editor) {
      setTextUnder(false);
      return;
    }
    let frame = 0;
    const measure = () => {
      frame = 0;
      setTextUnder(textOverlaps(root, row, editor));
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(measure);
    };
    measure();
    const mutations = new MutationObserver(schedule);
    mutations.observe(editor, { subtree: true, childList: true, characterData: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(composer);
    resize.observe(root);
    window.addEventListener("resize", schedule);
    editor.addEventListener("scroll", schedule);
    const fonts = "fonts" in document ? document.fonts : undefined;
    fonts?.addEventListener("loadingdone", schedule);
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      mutations.disconnect();
      resize.disconnect();
      window.removeEventListener("resize", schedule);
      editor.removeEventListener("scroll", schedule);
      fonts?.removeEventListener("loadingdone", schedule);
    };
  }, [collapsed, phrases]);

  const showToggle = collapsed && (overflow || phrases.length > 1);
  const blockedByControl = controlBlocked;
  const button = (phrase: string, closePopover: boolean) => (
    <button
      type="button"
      key={phrase}
      className="cb-quick-send"
      disabled={!ready && !blockedByControl}
      aria-disabled={blockedByControl || undefined}
      onClick={() => {
        if (closePopover) setExpanded(false);
        onSend(phrase);
      }}
      data-tip={ready ? phrase : unavailableLabel}
      aria-label={`${label}: ${phrase}`}
    >
      {phrase}
    </button>
  );

  return (
    <div ref={rootRef} className={`composer-quick-sends${overflow ? " has-overflow" : ""}${expanded ? " is-expanded" : ""}${textUnder ? " is-compact" : ""}`}>
      {expanded ? (
        <div className="cqs-popover" role="group" aria-label={label}>
          {phrases.map(phrase => button(phrase, true))}
        </div>
      ) : (
        <div ref={rowRef} className="cqs-row" role="group" aria-label={label}>
          {phrases.map(phrase => button(phrase, false))}
        </div>
      )}
      {showToggle ? (
        <button
          type="button"
          className="cqs-toggle"
          aria-expanded={expanded}
          aria-label={expanded ? collapseLabel : expandLabel}
          data-tip={expanded ? collapseLabel : expandLabel}
          onClick={() => setExpanded(open => !open)}
        >
          <Icon name={expanded ? "chevron-d" : "chevron-u"} extra="sm" />
        </button>
      ) : null}
    </div>
  );
}
