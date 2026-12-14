/**
 * Provider that owns the conversation whose token/quota popup is open.
 *
 * Telemetry only carries model selectors (`deepseek/deepseek-v4.1-flash`), and a
 * selector's prefix is a vendor, not necessarily the serving provider. The live
 * session snapshot has the canonical provider; historical sessions fall back to
 * the selector prefixes because their snapshot is no longer live.
 */
export function conversationProvider(input: {
  liveSessionId?: string | undefined;
  viewedSessionId?: string | undefined;
  liveProvider?: string | undefined;
  servedModel?: string | undefined;
  requestedModel?: string | undefined;
}): string | undefined {
  const live =
    input.liveSessionId !== undefined &&
    (input.viewedSessionId === undefined || input.viewedSessionId === input.liveSessionId)
      ? input.liveProvider || undefined
      : undefined;
  return (
    live ??
    (input.servedModel ? input.servedModel.split("/")[0] : undefined) ??
    (input.requestedModel ? input.requestedModel.split("/")[0] : undefined)
  );
}
