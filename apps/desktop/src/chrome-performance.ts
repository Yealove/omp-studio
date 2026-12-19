import { createMemorySampleGate, type MemorySample, type MemorySampleGateDecision } from "@omp-studio/studio-protocol";
import { CHROME_PERFORMANCE_CHANNEL, parseRendererPerformanceSample } from "./chrome-performance-shared.js";
import type { ChromeMetricsIpcMain, ChromeMetricsSender } from "./chrome-metrics.js";


let nextInstance = 0;
export function registerChromePerformanceIpc(options: { ipcMain: ChromeMetricsIpcMain;
  isTrustedSender: (sender: ChromeMetricsSender) => boolean; now?: () => number;
  onReject?: (reason: "untrusted" | "invalid") => void;
  emit: (sample: MemorySample, decision: MemorySampleGateDecision, instance: number) => void }) {
  const now = options.now ?? Date.now;
  const senders = new WeakMap<object, { at: number; instance: number; gate: ReturnType<typeof createMemorySampleGate> }>();
  const rejected = new WeakSet<object>();
  const reject = (sender: object, reason: "untrusted" | "invalid") => {
    if (rejected.has(sender)) return;
    rejected.add(sender);
    try { options.onReject?.(reason); } catch { /* Best effort local diagnostics. */ }
  };
  options.ipcMain.handle(CHROME_PERFORMANCE_CHANNEL, ({ sender }, input) => {
    if (sender.isDestroyed() || !options.isTrustedSender(sender)) { reject(sender, "untrusted"); return false; }
    const previous = senders.get(sender);
    if (previous !== undefined && now() - previous.at < 60_000) return false;
    const sample = parseRendererPerformanceSample(input);
    if (sample === undefined) { reject(sender, "invalid"); return false; }
    const entry = previous ?? { at: now(), instance: ++nextInstance, gate: createMemorySampleGate({ now }) };
    entry.at = now(); senders.set(sender, entry);
    const decision = entry.gate.observe(sample);
    if (decision.log) { try { options.emit(sample, decision, entry.instance); } catch { /* Best effort local diagnostics. */ } }
    return true;
  });
  return { dispose: () => options.ipcMain.removeHandler(CHROME_PERFORMANCE_CHANNEL) };
}
