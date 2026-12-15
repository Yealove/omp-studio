import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type {
  ComposerPreflightCheckInput,
  ComposerPreflightConfig,
  ComposerPreflightMessage,
  ComposerPreflightModel,
  ComposerPreflightModelOption,
  ComposerPreflightResult,
  ModelConfigReadModel,
} from "@omp-studio/client-contract";
import { hostText } from "./locale.js";
import { getAgentDir } from "./omp-discovery/paths.js";

const CONFIG_FILE = "studio-composer-preflight.json";
const MAX_DRAFT_CHARS = 12_000;
const MAX_MESSAGE_CHARS = 2_000;
const MAX_MESSAGES = 8;
export const PREFLIGHT_MAX_TOKENS = 700;

const TEXT_MODEL_KINDS: Readonly<Record<string, true>> = { chat: true, tiny: true, judge: true };

export function defaultPreflightConfigPath(agentDir = getAgentDir(homedir())): string {
  return join(agentDir, CONFIG_FILE);
}

/** Only the local Host owns this file; a damaged file falls back to disabled. */
export async function readComposerPreflightConfig(path = defaultPreflightConfigPath()): Promise<ComposerPreflightConfig> {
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
  let model: ComposerPreflightModel | undefined;
  if (modelRaw && typeof modelRaw === "object" && !Array.isArray(modelRaw)) {
    const { provider, id } = modelRaw as Record<string, unknown>;
    if (typeof provider === "string" && provider.trim() && typeof id === "string" && id.trim()) {
      model = { provider: provider.trim(), id: id.trim() };
    }
  }
  return { enabled, ...(model === undefined ? {} : { model }) };
}

export async function writeComposerPreflightConfig(
  config: ComposerPreflightConfig,
  path = defaultPreflightConfigPath(),
): Promise<ComposerPreflightConfig> {
  const sanitized: ComposerPreflightConfig = {
    enabled: config.enabled === true,
    ...(config.model ? { model: { provider: config.model.provider, id: config.model.id } } : {}),
  };
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(sanitized, null, 2)}\n`, "utf8");
  await rename(temporary, path);
  return sanitized;
}

/** Current configured providers only; credentials stay in Host/Runtime and are
 *  never echoed. Unavailable providers remain visible but cannot be selected. */
export function preflightModelOptions(models: ModelConfigReadModel): ComposerPreflightModelOption[] {
  const options: ComposerPreflightModelOption[] = [];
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

export function cleanPreflightMessages(messages: readonly ComposerPreflightMessage[] | undefined): ComposerPreflightMessage[] {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((message): message is ComposerPreflightMessage =>
      Boolean(message) && (message.role === "user" || message.role === "assistant") && typeof message.text === "string",
    )
    .slice(-MAX_MESSAGES)
    .map(message => ({ role: message.role, text: message.text.trim().slice(0, MAX_MESSAGE_CHARS) }))
    .filter(message => message.text.length > 0);
}

const PREFLIGHT_SYSTEM_PROMPT = [
  "You review the user's next message in an ongoing coding-assistant conversation before it is sent.",
  "Decide whether the draft identifies the target (file, function, feature, or behavior) clearly enough for the assistant to act without guessing.",
  "Return ONLY one JSON object, with no markdown fences:",
  '{"status":"clear"} when the draft is actionable as-is, including intentional short follow-ups like "continue" when the recent conversation unambiguously identifies the target.',
  '{"status":"needs_context","reason":"short explanation","suggestedText":"minimal improved message preserving the user\'s intent and language","questions":["optional concise clarifying question"]} when the draft is ambiguous or relies on an unresolved reference.',
  "Rules:",
  "- Never invent file paths, symbols, or requirements not present in the recent conversation.",
  "- When the target cannot be identified from the conversation, omit suggestedText and ask concise questions instead.",
  "- Keep suggestedText minimal; do not rewrite a clear request.",
  "- Do not include credentials, secrets, or private keys.",
].join("\n");

export function buildPreflightRequest(input: ComposerPreflightCheckInput): {
  readonly system: string;
  readonly prompt: string;
  readonly maxTokens: number;
} {
  const draft = input.text.trim().slice(0, MAX_DRAFT_CHARS);
  const messages = cleanPreflightMessages(input.messages);
  return {
    system: PREFLIGHT_SYSTEM_PROMPT,
    prompt: JSON.stringify({ recentConversation: messages, draft }),
    maxTokens: PREFLIGHT_MAX_TOKENS,
  };
}

function stripFence(text: string): string {
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(text.trim());
  return fenced ? fenced[1]!.trim() : text.trim();
}

/** Parse the model's JSON decision; throws on malformed output so the caller
 *  can fail open without blocking the user's message. */
export function parseComposerPreflightResponse(output: string): ComposerPreflightResult {
  const text = stripFence(output);
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Preflight response is not JSON");
  const parsed = JSON.parse(text.slice(start, end + 1)) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Preflight response is not an object");
  }
  const record = parsed as Record<string, unknown>;
  if (record.status === "clear") return { status: "clear" };
  if (record.status !== "needs_context") throw new Error("Preflight response has an unknown status");
  const reason = typeof record.reason === "string" ? record.reason.trim().slice(0, 1_000) : "";
  if (!reason) throw new Error("Preflight response is missing a reason");
  const suggestedText = typeof record.suggestedText === "string" && record.suggestedText.trim()
    ? record.suggestedText.trim().slice(0, MAX_DRAFT_CHARS)
    : undefined;
  const questions = Array.isArray(record.questions)
    ? record.questions
        .filter((question): question is string => typeof question === "string" && question.trim().length > 0)
        .map(question => question.trim().slice(0, 500))
        .slice(0, 4)
    : [];
  return {
    status: "needs_context",
    reason,
    ...(suggestedText === undefined ? {} : { suggestedText }),
    ...(questions.length === 0 ? {} : { questions }),
  };
}
