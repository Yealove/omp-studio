import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type {
  ComposerPolishConfig,
  ComposerPolishMessage,
  ComposerPolishModel,
  ComposerPolishModelOption,
  ComposerPolishResult,
  ComposerPolishRunInput,
  ModelConfigReadModel,
} from "@omp-studio/client-contract";
import { hostText } from "./locale.js";
import { getAgentDir } from "./omp-discovery/paths.js";

const CONFIG_FILE = "studio-composer-polish.json";
const MAX_DRAFT_CHARS = 12_000;
const MAX_MESSAGE_CHARS = 2_000;
const MAX_MESSAGES = 8;
const MAX_SYSTEM_PROMPT_CHARS = 20_000;
export const POLISH_MAX_TOKENS = 4096;

const TEXT_MODEL_KINDS: Readonly<Record<string, true>> = { chat: true, tiny: true, judge: true };

export function defaultPolishConfigPath(agentDir = getAgentDir(homedir())): string {
  return join(agentDir, CONFIG_FILE);
}

/** Only the local Host owns this file; a damaged file falls back to disabled. */
export async function readComposerPolishConfig(path = defaultPolishConfigPath()): Promise<ComposerPolishConfig> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch {
    return { enabled: false };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { enabled: false };
  const record = raw as Record<string, unknown>;
  const enabled = record.enabled === true;
  const modelRaw = record.model;
  let model: ComposerPolishModel | undefined;
  if (modelRaw && typeof modelRaw === "object" && !Array.isArray(modelRaw)) {
    const { provider, id } = modelRaw as Record<string, unknown>;
    if (typeof provider === "string" && provider.trim() && typeof id === "string" && id.trim()) {
      model = { provider: provider.trim(), id: id.trim() };
    }
  }
  const systemPrompt = typeof record.systemPrompt === "string" && record.systemPrompt.trim()
    ? record.systemPrompt.trim().slice(0, MAX_SYSTEM_PROMPT_CHARS)
    : undefined;
  return {
    enabled,
    ...(model === undefined ? {} : { model }),
    ...(systemPrompt === undefined ? {} : { systemPrompt }),
  };
}

export async function writeComposerPolishConfig(
  config: ComposerPolishConfig,
  path = defaultPolishConfigPath(),
): Promise<ComposerPolishConfig> {
  const systemPrompt = config.systemPrompt?.trim();
  const sanitized: ComposerPolishConfig = {
    enabled: config.enabled === true,
    ...(config.model ? { model: { provider: config.model.provider, id: config.model.id } } : {}),
    ...(systemPrompt ? { systemPrompt: systemPrompt.slice(0, MAX_SYSTEM_PROMPT_CHARS) } : {}),
  };
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(sanitized, null, 2)}\n`, "utf8");
  await rename(temporary, path);
  return sanitized;
}

/** Current configured providers only; credentials stay in Host/Runtime and are
 *  never echoed. Unavailable providers remain visible but cannot be selected. */
export function polishModelOptions(models: ModelConfigReadModel): ComposerPolishModelOption[] {
  const options: ComposerPolishModelOption[] = [];
  for (const provider of models.providers) {
    const providerUnavailable =
      !provider.enabled ? hostText("供应商已禁用", "Provider is disabled")
        : provider.status === "not-authenticated" ? hostText("供应商尚未认证", "Provider is not authenticated")
          : provider.status === "config-error" ? hostText("供应商配置有误", "Provider configuration is invalid")
            : undefined;
    for (const model of provider.models) {
      if (model.kind !== undefined && TEXT_MODEL_KINDS[model.kind] !== true) continue;
      const modelUnavailable =
        providerUnavailable ?? (model.status === "disabled" ? hostText("模型已禁用", "Model is disabled") : undefined);
      options.push({
        provider: provider.id,
        providerName: provider.name,
        id: model.id,
        name: model.name,
        selector: `${provider.id}/${model.id}`,
        available: modelUnavailable === undefined,
        ...(modelUnavailable === undefined ? {} : { reason: modelUnavailable }),
      });
    }
  }
  options.sort((left, right) => {
    if (left.available !== right.available) return left.available ? -1 : 1;
    return left.selector.localeCompare(right.selector);
  });
  return options;
}

export function cleanPolishMessages(messages: readonly ComposerPolishMessage[] | undefined): ComposerPolishMessage[] {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((message): message is ComposerPolishMessage =>
      Boolean(message) && (message.role === "user" || message.role === "assistant") && typeof message.text === "string",
    )
    .slice(-MAX_MESSAGES)
    .map(message => ({ role: message.role, text: message.text.trim().slice(0, MAX_MESSAGE_CHARS) }))
    .filter(message => message.text.length > 0);
}

export const DEFAULT_POLISH_SYSTEM_PROMPT = [
  "You polish the user's next message in an ongoing coding-assistant conversation before it is sent.",
  "Rewrite the draft so the assistant can clearly understand the request while preserving the user's intent, language, tone, and technical details.",
  "Return ONLY one JSON object, with no markdown fences:",
  '{"status":"unchanged","reason":"brief reason"} when the draft is already clear or no useful improvement is possible.',
  '{"status":"polished","text":"improved draft","reason":"brief reason"} when a clearer version is possible.',
  "Rules:",
  "- Preserve all file paths, symbols, commands, code blocks, versions, and quoted text exactly.",
  "- Use the recent conversation only to make unresolved references explicit when the target is unambiguous; never guess or invent files, symbols, or requirements.",
  "- Do not add new requirements, remove intent, or change formatting/prefixes/commands such as /, !!, or $$.",
  "- Keep the rewrite concise and in the same language as the draft.",
  "- Do not include credentials, secrets, or private keys.",
].join("\n");

export function buildPolishRequest(input: ComposerPolishRunInput, customSystemPrompt?: string): {
  readonly system: string;
  readonly prompt: string;
  readonly maxTokens: number;
} {
  const draft = input.text.trim().slice(0, MAX_DRAFT_CHARS);
  const messages = cleanPolishMessages(input.messages);
  const prompt = customSystemPrompt?.trim();
  return {
    system: prompt ? prompt.slice(0, MAX_SYSTEM_PROMPT_CHARS) : DEFAULT_POLISH_SYSTEM_PROMPT,
    prompt: JSON.stringify({ recentConversation: messages, draft }),
    maxTokens: POLISH_MAX_TOKENS,
  };
}

function stripFence(text: string): string {
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(text.trim());
  return fenced ? fenced[1]!.trim() : text.trim();
}

/** Parse the model's JSON decision; throws on malformed output so the caller
 *  can fail without touching the draft. */
export function parseComposerPolishResponse(output: string): ComposerPolishResult {
  const text = stripFence(output);
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Polish response is not JSON");
  const parsed = JSON.parse(text.slice(start, end + 1)) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Polish response is not an object");
  }
  const record = parsed as Record<string, unknown>;
  const reason = typeof record.reason === "string" && record.reason.trim()
    ? record.reason.trim().slice(0, 1_000)
    : undefined;
  if (record.status === "unchanged") {
    return { status: "unchanged", ...(reason === undefined ? {} : { reason }) };
  }
  if (record.status !== "polished") throw new Error("Polish response has an unknown status");
  const textValue = typeof record.text === "string" ? record.text.trim().slice(0, MAX_DRAFT_CHARS) : "";
  if (!textValue) throw new Error("Polish response is missing text");
  return { status: "polished", text: textValue, ...(reason === undefined ? {} : { reason }) };
}
