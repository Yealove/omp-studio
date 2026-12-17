import { completeSimple } from "@oh-my-pi/pi-ai";
import type { AgentSession } from "../../session/agent-session";
import type { ModelTextGenerateOperation, ModelTextGenerateResult } from "../generated/contracts/composer-polish";
import { SessionControlError } from "./session-control-service";

/** Generic one-shot text generation for Studio-owned features (manual draft polish).
 *  Uses the Runtime's configured model stack and credentials; never touches the
 *  conversation transcript, tools, or session queue. */
export class StudioTextGenerationService {
	constructor(readonly session: AgentSession) {}

	async generate(operation: ModelTextGenerateOperation): Promise<ModelTextGenerateResult> {
		if (!operation.prompt.trim()) {
			throw new SessionControlError("INVALID_ARGUMENT", "Text generation prompt is empty");
		}
		const model = this.session.modelRegistry.find(operation.provider, operation.id);
		if (!model) {
			throw new SessionControlError(
				"INVALID_ARGUMENT",
				`Model ${operation.provider}/${operation.id} is not available`,
			);
		}
		const timeout = AbortSignal.timeout(30_000);
		const message = await completeSimple(
			model,
			{
				...(operation.system?.trim() ? { systemPrompt: [operation.system.trim()] } : {}),
				messages: [{ role: "user", content: operation.prompt, timestamp: Date.now() }],
			},
			{
				apiKey: this.session.modelRegistry.resolver(model, this.session.sessionId),
				disableReasoning: true,
				maxTokens: operation.maxTokens ?? 512,
				temperature: 0,
				signal: timeout,
			},
		);
		if (message.stopReason === "error" || message.stopReason === "aborted") {
			const detail =
				"errorMessage" in message && typeof message.errorMessage === "string" ? message.errorMessage : undefined;
			throw new SessionControlError("COMMAND_BLOCKED", detail?.slice(0, 500) || "Text generation failed");
		}
		if (message.stopReason === "length") {
			throw new SessionControlError("COMMAND_BLOCKED", "Model reply was truncated by the token limit");
		}
		const text = message.content
			.filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
			.map(part => part.text)
			.join("")
			.trim();
		if (!text) throw new SessionControlError("COMMAND_BLOCKED", "Model returned an empty reply");
		return { text };
	}
}
