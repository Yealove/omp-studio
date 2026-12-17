import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelConfigReadModel } from "@omp-studio/client-contract";
import {
  buildPolishRequest,
  parseComposerPolishResponse,
  polishModelOptions,
  readComposerPolishConfig,
  writeComposerPolishConfig,
} from "../src/composer-polish.js";

test("polish config round-trips and a damaged file falls back to disabled", async () => {
  const directory = await mkdtemp(join(tmpdir(), "composer-polish-"));
  try {
    const path = join(directory, "config.json");
    await writeComposerPolishConfig({
      enabled: true,
      model: { provider: "openai", id: "gpt-4.1-mini" },
      systemPrompt: "Custom polish prompt",
    }, path);
    assert.deepEqual(await readComposerPolishConfig(path), {
      enabled: true,
      model: { provider: "openai", id: "gpt-4.1-mini" },
      systemPrompt: "Custom polish prompt",
    });
    await writeFile(path, "{broken", "utf8");
    assert.deepEqual(await readComposerPolishConfig(path), { enabled: false });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("polish model options keep configured text models and mark unavailable ones with a reason", () => {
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
  const options = polishModelOptions(models);
  assert.deepEqual(options.map(option => option.selector), ["openai/gpt-4.1-mini", "local/qwen"]);
  assert.equal(options[0]?.available, true);
  assert.equal(options[1]?.available, false);
  assert.ok(options[1]?.reason);
});

test("polish request bounds recent messages and parser accepts unchanged or polished JSON", () => {
  const request = buildPolishRequest({
    text: "  change this  ",
    messages: Array.from({ length: 12 }, (_, index) => ({
      role: index % 2 === 0 ? "user" as const : "assistant" as const,
      text: `message ${index}`,
    })),
  });
  assert.equal(request.maxTokens, 4096);
  const parsed = JSON.parse(request.prompt) as { draft: string; recentConversation: Array<{ text: string }> };
  assert.equal(parsed.draft, "change this");
  assert.equal(parsed.recentConversation.length, 8);
  assert.equal(parsed.recentConversation[0]?.text, "message 4");
  assert.ok(request.system.includes("polished"));
  assert.equal(buildPolishRequest({ text: "x" }, "Custom prompt").system, "Custom prompt");
  assert.deepEqual(parseComposerPolishResponse('{"status":"unchanged","reason":"clear"}'), {
    status: "unchanged",
    reason: "clear",
  });
  assert.deepEqual(parseComposerPolishResponse('```json\n{"status":"polished","text":"edit src/a.ts","reason":"named target"}\n```'), {
    status: "polished",
    text: "edit src/a.ts",
    reason: "named target",
  });
  assert.throws(() => parseComposerPolishResponse("not json"));
  assert.throws(() => parseComposerPolishResponse('{"status":"maybe"}'));
  assert.throws(() => parseComposerPolishResponse('{"status":"polished","text":"   "}'));
});
