import type { ComposerPreflightResult, ComposerPreflightSettings } from "@omp-studio/studio-protocol";

export function previewPreflightSettings(zh: boolean): ComposerPreflightSettings {
  return {
    enabled: true,
    model: { provider: "openai", id: "gpt-4.1-mini" },
    runtimeSupported: true,
    models: [
      { provider: "openai", providerName: "OpenAI", id: "gpt-4.1-mini", name: "GPT-4.1 mini", selector: "openai/gpt-4.1-mini", available: true },
      { provider: "anthropic", providerName: "Anthropic", id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", selector: "anthropic/claude-sonnet-4-5", available: true },
      { provider: "local", providerName: zh ? "本地供应商" : "Local provider", id: "qwen", name: "Qwen", selector: "local/qwen", available: false, reason: zh ? "供应商尚未认证" : "Provider is not authenticated" },
    ],
  };
}

export function previewPreflightSuggestion(zh: boolean): Extract<ComposerPreflightResult, { status: "needs_context" }> {
  return zh
    ? {
        status: "needs_context",
        reason: "“这里”没有指向具体文件或函数；上一轮提到了两个改动位置。",
        suggestedText: "把 src/composer/serialize.ts 里 serializeDoc 的图片分支改成保留顺序，其它改动先不动。",
        questions: ["你指的是 serializeDoc 还是 WorkbenchCanvas 的 sendPrompt？"],
      }
    : {
        status: "needs_context",
        reason: "\"This\" does not point to a specific file or function; the previous turn touched two locations.",
        suggestedText: "Update the image branch in serializeDoc in src/composer/serialize.ts to preserve order; leave the other change untouched.",
        questions: ["Do you mean serializeDoc or sendPrompt in WorkbenchCanvas?"],
      };
}
