import { createContext, useContext, useLayoutEffect, useSyncExternalStore, type ReactNode } from "react";
import "./mobileWeb.css";

/** Matches phone/tablet viewports and touch-first devices; desktop pointers
 * keep the original workbench layout and resize switches automatically. */
const VIEWPORT_QUERY = "(max-width: 1023px)";
const TOUCH_QUERY = "(hover: none) and (pointer: coarse)";

function matchesTouchPrimary(): boolean {
  return (typeof navigator !== "undefined" && (navigator.maxTouchPoints ?? 0) > 0)
    && typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia(TOUCH_QUERY).matches;
}

function matchesMobile(): boolean {
  return typeof window !== "undefined" && (window.innerWidth < 1024 || matchesTouchPrimary());
}

function subscribeMobile(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const viewport = typeof window.matchMedia === "function" ? window.matchMedia(VIEWPORT_QUERY) : undefined;
  const touch = typeof window.matchMedia === "function" ? window.matchMedia(TOUCH_QUERY) : undefined;
  viewport?.addEventListener("change", callback);
  touch?.addEventListener("change", callback);
  window.addEventListener("resize", callback);
  return () => {
    viewport?.removeEventListener("change", callback);
    touch?.removeEventListener("change", callback);
    window.removeEventListener("resize", callback);
  };
}

const MobileWebContext = createContext(false);

/** Only the cloned mobile Web entry (and the local preview harness) wraps the
 * app in this provider. The default app never sees mobile display rules. */
export function MobileWebProvider({ children }: { children: ReactNode }) {
  const mobile = useSyncExternalStore(subscribeMobile, matchesMobile, () => false);
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (!mobile) {
      delete root.dataset.mobileWeb;
      return;
    }
    root.dataset.mobileWeb = "true";
    return () => {
      delete root.dataset.mobileWeb;
    };
  }, [mobile]);
  return <MobileWebContext.Provider value={mobile}>{children}</MobileWebContext.Provider>;
}

/** True only in the mobile Web entry while the viewport is phone/tablet sized. */
export function useMobileWeb(): boolean {
  return useContext(MobileWebContext);
}
