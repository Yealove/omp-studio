import { describe, expect, it } from "bun:test";
import { completeSimple, type SimpleStreamOptions } from "@oh-my-pi/pi-ai";
import type { Api, FetchImpl, Model, ModelSpec } from "@oh-my-pi/pi-ai/types";
import { buildModel } from "@oh-my-pi/pi-catalog/build";

const COMMANDCODE_URL = "https://api.commandcode.ai/provider/v1";
const HEADER = "CommandCode-Session-Id";

function makeModel<TApi extends Api>(
	api: TApi,
	provider: string,
	id: string,
	baseUrl: string,
	extra: Pick<ModelSpec<TApi>, "providerType" | "compat"> = {},
): Model<TApi> {
	return buildModel({
		...extra,
		provider,
		id,
		name: id,
		api,
		baseUrl,
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 200_000,
		maxTokens: 4096,
	});
}

const commandCodeCompletions = () =>
	makeModel("openai-completions", "commandcode", "minimax/minimax-m4", COMMANDCODE_URL);
const commandCodeResponses = () =>
	makeModel("openai-responses", "commandcode", "deepseek/deepseek-v4.1-flash", COMMANDCODE_URL);
const commandCodeAnthropic = () =>
	makeModel("anthropic-messages", "commandcode", "claude-sonnet-5", COMMANDCODE_URL);

const sse = (frames: unknown[]) =>
	new Response(frames.map(frame => `data: ${typeof frame === "string" ? frame : JSON.stringify(frame)}\n\n`).join(""), {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});

const chatSse = () =>
	sse([
		{ id: "x", object: "chat.completion.chunk", created: 0, choices: [{ index: 0, delta: { content: "ok" }, finish_reason: null }] },
		{ id: "x", object: "chat.completion.chunk", created: 0, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
		"[DONE]",
	]);

const responsesSse = () =>
	sse([
		{ type: "response.output_text.delta", delta: "ok" },
		{
			type: "response.completed",
			response: {
				status: "completed",
				usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8, input_tokens_details: { cached_tokens: 0 } },
			},
		},
	]);

const anthropicSse = () => {
	const events = [
		{
			type: "message_start",
			message: { id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-5", content: [], usage: { input_tokens: 1, output_tokens: 0 } },
		},
		{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
		{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
		{ type: "content_block_stop", index: 0 },
		{ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
		{ type: "message_stop" },
	];
	return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
};

const responder = (api: Api) =>
	api === "openai-responses" ? responsesSse : api === "anthropic-messages" ? anthropicSse : chatSse;

/** Runs one `completeSimple` turn and returns every HTTP header set the provider sent. */
async function wireHeaders<TApi extends Api>(
	target: Model<TApi>,
	options: Omit<SimpleStreamOptions, "fetch"> = {},
	respond: (attempt: number) => Response = () => responder(target.api)(),
): Promise<Headers[]> {
	const seen: Headers[] = [];
	let attempt = 0;
	const fetch: FetchImpl = async (input, init) => {
		seen.push(new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)));
		return respond(++attempt);
	};
	const result = await completeSimple(
		target,
		{ messages: [{ role: "user", content: "hi", timestamp: 0 }] },
		{ apiKey: "test-key", ...options, fetch },
	);
	expect(result.stopReason).toBe("stop");
	expect(seen.length).toBeGreaterThan(0);
	return seen;
}

describe("Command Code session id on final chat requests", () => {
	it("carries the conversation id across all three chat protocols", async () => {
		for (const model of [commandCodeCompletions(), commandCodeResponses(), commandCodeAnthropic()]) {
			const [headers] = await wireHeaders(model, { sessionId: "session-test-001" });
			expect(headers.get(HEADER)).toBe("session-test-001");
		}
	});

	it("keeps one id within a session and isolates independent sessions", async () => {
		const model = commandCodeResponses();
		const first = await wireHeaders(model, { sessionId: "session-a" });
		const second = await wireHeaders(model, { sessionId: "session-a" });
		const other = await wireHeaders(model, { sessionId: "session-b" });
		expect(first[0].get(HEADER)).toBe("session-a");
		expect(second[0].get(HEADER)).toBe("session-a");
		expect(other[0].get(HEADER)).toBe("session-b");
	});

	it("sends the header with prompt cache disabled on every protocol", async () => {
		for (const model of [commandCodeCompletions(), commandCodeResponses(), commandCodeAnthropic()]) {
			const [headers] = await wireHeaders(model, { sessionId: "session-test-001", cacheRetention: "none" });
			expect(headers.get(HEADER)).toBe("session-test-001");
		}
	});

	it("uses the conversation id, not an explicit prompt cache key", async () => {
		for (const model of [commandCodeCompletions(), commandCodeResponses(), commandCodeAnthropic()]) {
			const [headers] = await wireHeaders(model, {
				sessionId: "conversation-123",
				promptCacheKey: "shared-cache-456",
			});
			expect(headers.get(HEADER)).toBe("conversation-123");
		}
	});

	it("recognizes a custom provider declaring providerType: commandcode", async () => {
		const alias = makeModel(
			"openai-completions",
			"my-commandcode",
			"minimax/minimax-m4",
			"https://my-gateway.example/v1",
			{ providerType: "commandcode" },
		);
		const [headers] = await wireHeaders(alias, { sessionId: "session-alias" });
		expect(headers.get(HEADER)).toBe("session-alias");
	});

	it("preserves an existing caller header regardless of casing", async () => {
		for (const model of [commandCodeCompletions(), commandCodeResponses(), commandCodeAnthropic()]) {
			const [headers] = await wireHeaders(model, {
				sessionId: "session-test-001",
				headers: { "commandcode-session-id": "custom-session-001" },
			});
			expect(headers.get(HEADER)).toBe("custom-session-001");
			expect([...headers.keys()].filter(name => name.toLowerCase() === HEADER.toLowerCase())).toEqual([
				"commandcode-session-id",
			]);
		}
	});

	it("generates a session id when the inference entrypoint receives none", async () => {
		const [headers] = await wireHeaders(commandCodeCompletions());
		expect(headers.get(HEADER)).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
		);
	});

	it("reuses the same id across HTTP retries", async () => {
		const seen = await wireHeaders(
			commandCodeCompletions(),
			{ sessionId: "session-retry" },
			attempt =>
				attempt === 1
					? new Response("rate limited", { status: 429, headers: { "retry-after": "0", "content-type": "text/plain" } })
					: chatSse(),
		);
		expect(seen.length).toBeGreaterThan(1);
		for (const headers of seen) expect(headers.get(HEADER)).toBe("session-retry");
	});

	it("keeps existing protocol headers and honors parentSessionId only where upstream does", async () => {
		const [completions] = await wireHeaders(commandCodeCompletions(), {
			sessionId: "session-001",
			parentSessionId: "parent-001",
		});
		expect(completions.get(HEADER)).toBe("session-001");
		expect(completions.get("x-session-id")).toBe("parent-001");

		const [anthropic] = await wireHeaders(commandCodeAnthropic(), { sessionId: "session-001" });
		expect(anthropic.get(HEADER)).toBe("session-001");
		expect(anthropic.get("X-Claude-Code-Session-Id")).toBe("session-001");
		expect(anthropic.get("x-session-id")).toBe("session-001");
	});

	it("uses a side request's own session id", async () => {
		const [headers] = await wireHeaders(commandCodeAnthropic(), { sessionId: "subagent-session-002" });
		expect(headers.get(HEADER)).toBe("subagent-session-002");
	});

	it("does not inject the header for other providers", async () => {
		const others = [
			makeModel("openai-completions", "openai", "gpt-5.5", "https://api.openai.com/v1"),
			makeModel("openai-responses", "deepseek", "deepseek-chat", "https://api.deepseek.com"),
			makeModel("anthropic-messages", "anthropic", "claude-sonnet-4-6", "https://api.anthropic.com"),
		];
		for (const model of others) {
			const [headers] = await wireHeaders(model, { sessionId: "session-test-001" });
			expect(headers.has(HEADER)).toBe(false);
		}
	});
});
