export const QUICK_SEND_MAX_PHRASES = 4;
export const QUICK_SEND_MAX_LENGTH = 40;

function cleanPhrases(list: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const text = item.trim().slice(0, QUICK_SEND_MAX_LENGTH);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    result.push(text);
    if (result.length >= QUICK_SEND_MAX_PHRASES) break;
  }
  return result;
}

/** null means "follow the UI language default" (继续 / Continue); an array is user data. */
export function parseStoredQuickSendPhrases(value: unknown): string[] | null {
  return Array.isArray(value) ? cleanPhrases(value) : null;
}

export function resolveQuickSendPhrases(stored: readonly string[] | null | undefined, zh: boolean): string[] {
  return cleanPhrases(stored ?? [zh ? "继续" : "Continue"]);
}
