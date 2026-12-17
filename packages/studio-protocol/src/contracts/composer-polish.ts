/** Host-owned manual draft polish. Product logic lives in the Host;
 *  the Runtime only executes a generic single-shot text generation request. */

export interface ComposerPolishModel {
  readonly provider: string;
  readonly id: string;
}

export interface ComposerPolishModelOption {
  readonly provider: string;
  readonly providerName: string;
  readonly id: string;
  readonly name: string;
  readonly selector: string;
  readonly available: boolean;
  readonly reason?: string;
}

export interface ComposerPolishConfig {
  readonly enabled: boolean;
  readonly model?: ComposerPolishModel;
  /** Custom system prompt override; omitted uses the Host default. */
  readonly systemPrompt?: string;
}

export interface ComposerPolishSettings extends ComposerPolishConfig {
  /** Effective prompt (custom override or Host default). */
  readonly systemPrompt: string;
  readonly defaultSystemPrompt: string;
  readonly systemPromptOverridden: boolean;
  readonly models: readonly ComposerPolishModelOption[];
  /** Current Runtime advertises the generic `model.text.generate` capability. */
  readonly runtimeSupported: boolean;
  readonly unavailableReason?: string;
}

export interface ComposerPolishMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
}

export interface ComposerPolishRunInput {
  readonly text: string;
  /** Recent transcript excerpt supplied by the client; bounded by the Host. */
  readonly messages?: readonly ComposerPolishMessage[];
}

export type ComposerPolishResult =
  | { readonly status: "unchanged"; readonly reason?: string }
  | { readonly status: "polished"; readonly text: string; readonly reason?: string };

export interface ComposerPolishSetInput {
  readonly enabled: boolean;
  /** null or omitted clears the selected model. */
  readonly model?: ComposerPolishModel | null;
  /** undefined preserves, null restores the Host default, string sets a custom prompt. */
  readonly systemPrompt?: string | null;
}

/** Generic one-shot text generation executed by the Runtime's model stack. */
export interface ModelTextGenerateOperation {
  readonly kind: "model.text.generate";
  readonly provider: string;
  readonly id: string;
  readonly system?: string;
  readonly prompt: string;
  readonly maxTokens?: number;
}

export interface ModelTextGenerateResult {
  readonly text: string;
}
