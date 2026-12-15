import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelConfigReadModel } from "@omp-studio/client-contract";
import {
  buildPreflightRequest,
  parseComposerPreflightResponse,
  preflightModelOptions,
  readComposerPreflightConfig,
  writeComposerPreflightConfig,
} from "../src/composer-preflight.js";

test("preflight config round-trips and a damaged file falls back to disabled", async () => {
  const directory = await mkdtemp(join(tmpdir(), "composer-preflight-"));
  try {
    const path = join(directory, "config.json");
    await writeComposerPreflightConfig({ enabled: true, model: { provider: "openai", id: "gpt-4.1-mini" } }, path);
    assert.deepEqual(await readComposerPreflightConfig(path), {
      enabled: true,
      model: { provider: "openai", id: "gpt-4.1-mini" },
    });
    await writeFile(path, "{broken", "utf8");
    assert.deepEqual(await readComposerPreflightConfig(path), { enabled: false });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("preflight model options keep configured text models and mark unavailable ones with a reason", () => {
  const models = {
    providers: [
      {
        id: "openai", name: "OpenAI", enabled: true, status: "available",
        models: [
          { id: "gpt-4.1-mini", name: "GPT-4.1 mini", kind: "chat", status: "available" },
          { id: "dall-e", name: "DALL-E", kind: "image", status: "available" },
        ],
      },
      {
        id: "local", name: "Local", enabled: false, status: "disabled",
        models: [{ id: "qwen", name: "Qwen", kind: "chat", status: "available" }],
      },
    ],
  } as unknown as ModelConfigReadModel;
  const options = preflightModelOptions(models);
  assert.deepEqual(options.map(option => option.selector), ["openai/gpt-4.1-mini", "local/qwen"]);
  assert.equal(options[0]?.available, true);
  assert.equal(options[1]?.available, false);
  assert.ok(options[1]?.reason);
});

test("preflight request bounds recent messages and parser accepts clear or supplemented JSON", () => {
  const request = buildPreflightRequest({
    text: "  change this  ",
    messages: Array.from({ length: 12 }, (_, index) => ({
      role: index % 2 === 0 ? "user" as const : "assistant" as const,
      text: `message ${index}`,
    })),
  });
  const parsed = JSON.parse(request.prompt) as { draft: string; recentConversation: Array<{ text: string }> };
  assert.equal(parsed.draft, "change this");
  assert.equal(parsed.recentConversation.length, 8);
  assert.equal(parsed.recentConversation[0]?.text, "message 4");
  assert.ok(request.system.includes("needs_context"));
  assert.deepEqual(parseComposerPreflightResponse('{"status":"clear"}'), { status: "clear" });
  assert.deepEqual(parseComposerPreflightResponse('```json\n{"status":"needs_context","reason":"missing file","suggestedText":"edit src/a.ts","questions":["which function?"]}\n```'), {
    status: "needs_context",
    reason: "missing file",
    suggestedText: "edit src/a.ts",
    questions: ["which function?"],
  });
  assert.throws(() => parseComposerPreflightResponse("not json"));
  assert.throws(() => parseComposerPreflightResponse('{"status":"maybe"}'));
});
