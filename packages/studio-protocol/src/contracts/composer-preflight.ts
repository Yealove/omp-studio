/** Host-owned send-time context preflight. Product logic lives in the Host;
 *  the Runtime only executes a generic single-shot text generation request. */

export interface ComposerPreflightModel {
  readonly provider: string;
  readonly id: string;
}

export interface ComposerPreflightModelOption {
  readonly provider: string;
  readonly providerName: string;
  readonly id: string;
  readonly name: string;
  readonly selector: string;
  readonly available: boolean;
  readonly reason?: string;
}

export interface ComposerPreflightConfig {
  readonly enabled: boolean;
  readonly model?: ComposerPreflightModel;
}

export interface ComposerPreflightSettings extends ComposerPreflightConfig {
  readonly models: readonly ComposerPreflightModelOption[];
  /** Current Runtime advertises the generic `model.text.generate` capability. */
  readonly runtimeSupported: boolean;
  readonly unavailableReason?: string;
}

export interface ComposerPreflightMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
}

export interface ComposerPreflightCheckInput {
  readonly text: string;
  /** Recent transcript excerpt supplied by the client; bounded by the Host. */
  readonly messages?: readonly ComposerPreflightMessage[];
}

export type ComposerPreflightResult =
  | { readonly status: "clear" }
  | {
      readonly status: "needs_context";
      readonly reason: string;
      readonly suggestedText?: string;
      readonly questions?: readonly string[];
    };

export interface ComposerPreflightSetInput {
  readonly enabled: boolean;
  /** null or omitted clears the selected model. */
  readonly model?: ComposerPreflightModel | null;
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
