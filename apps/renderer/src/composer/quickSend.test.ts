import { expect, it } from "vitest";
import { parseStoredQuickSendPhrases, QUICK_SEND_MAX_LENGTH, QUICK_SEND_MAX_PHRASES, resolveQuickSendPhrases } from "./quickSend";

it("uses a localized default when no custom phrases are stored", () => {
  expect(resolveQuickSendPhrases(null, true)).toEqual(["继续"]);
  expect(resolveQuickSendPhrases(undefined, false)).toEqual(["Continue"]);
});

it("keeps an explicitly empty list disabled", () => {
  expect(parseStoredQuickSendPhrases([])).toEqual([]);
  expect(resolveQuickSendPhrases([], true)).toEqual([]);
});

it("trims, deduplicates, limits length and caps the phrase count when restoring settings", () => {
  const stored = parseStoredQuickSendPhrases([" 继续 ", "继续", "", 3, "x".repeat(60), "确认", "好", "再来"]);
  expect(stored).toHaveLength(QUICK_SEND_MAX_PHRASES);
  expect(stored?.[0]).toBe("继续");
  expect(stored?.[1]).toHaveLength(QUICK_SEND_MAX_LENGTH);
  expect(parseStoredQuickSendPhrases("bad")).toBeNull();
});
