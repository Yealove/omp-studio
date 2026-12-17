import type { ComposerPolishResult, ComposerPolishSettings } from "@omp-studio/studio-protocol";

const PREVIEW_DEFAULT_PROMPT = "You polish the user's next message in an ongoing coding-assistant conversation before it is sent. Return only JSON.";

export function previewPolishSettings(zh: boolean): ComposerPolishSettings {
  return {
    enabled: true,
    model: { provider: "openai", id: "gpt-4.1-mini" },
    systemPrompt: PREVIEW_DEFAULT_PROMPT,
    defaultSystemPrompt: PREVIEW_DEFAULT_PROMPT,
    systemPromptOverridden: false,
    runtimeSupported: true,
    models: [
      { provider: "openai", providerName: "OpenAI", id: "gpt-4.1-mini", name: "GPT-4.1 mini", selector: "openai/gpt-4.1-mini", available: true },
      { provider: "anthropic", providerName: "Anthropic", id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", selector: "anthropic/claude-sonnet-4-5", available: true },
      { provider: "local", providerName: zh ? "本地供应商" : "Local provider", id: "qwen", name: "Qwen", selector: "local/qwen", available: false, reason: zh ? "供应商尚未认证" : "Provider is not authenticated" },
    ],
  };
}

export function previewPolishResult(zh: boolean): Extract<ComposerPolishResult, { status: "polished" }> {
  return zh
    ? {
        status: "polished",
        text: "把 src/composer/serialize.ts 里 serializeDoc 的图片分支改成保留图片原有顺序，其它改动先不动。",
        reason: "根据最近一轮提到的位置补全了目标文件和改动范围。",
      }
    : {
        status: "polished",
        text: "Update the image branch in serializeDoc in src/composer/serialize.ts to preserve the original image order; leave the other change untouched.",
        reason: "Made the target file and scope explicit using the latest turn.",
      };
}
