import type { PerformanceCounters } from "@omp-studio/studio-protocol";
import { sessionSwitchPerformance } from "../sessionSwitchPerformance";

type SwitchTiming = {
  startedAt: number | undefined;
  openedAt: number | undefined;
  committedAt: number | undefined;
  openMs: number;
};

const timing: SwitchTiming = { startedAt: undefined, openedAt: undefined, committedAt: undefined, openMs: 0 };

/** Called when a conversation pane creates its engine, after the click. */
export function beginConversationSwitch(): void {
  timing.startedAt = performance.now();
  timing.openedAt = undefined;
  timing.committedAt = undefined;
  timing.openMs = 0;
}

export function markConversationOpened(openMs: number): void {
  timing.openMs = openMs;
  timing.openedAt = performance.now();
}

/** Called from the first layout effect that has rows to paint. */
export function markConversationCommitted(): void {
  if (timing.startedAt === undefined || timing.committedAt !== undefined) return;
  timing.committedAt = performance.now();
  if (sessionSwitchPerformance.enabled()) {
    console.info("[conversation.timing]", conversationSwitchCounters());
  }
}

export function conversationSwitchCounters(): PerformanceCounters {
  const start = timing.startedAt;
  if (start === undefined) return {};
  const now = performance.now();
  const end = timing.committedAt ?? now;
  return {
    pending: timing.committedAt === undefined ? 1 : 0,
    openMs: Math.round(timing.openMs * 10) / 10,
    commitLagMs: timing.openedAt === undefined ? 0 : Math.round((end - timing.openedAt) * 10) / 10,
    totalMs: Math.round((end - start) * 10) / 10,
    elapsedMs: Math.round((now - start) * 10) / 10,
  };
}
