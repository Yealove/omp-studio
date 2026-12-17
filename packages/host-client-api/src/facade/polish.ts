import { randomUUID } from "node:crypto";
import type {
  ClientCommandAccepted,
  ClientCommandRequest,
  ClientQueryRequest,
  ClientQueryResponse,
  CommandName,
  ModelConfigReadModel,
  QueryName,
} from "@omp-studio/client-contract";
import type {
  ComposerPolishConfig,
  ComposerPolishModel,
  ComposerPolishModelOption,
  ComposerPolishResult,
  ComposerPolishRunInput,
  ComposerPolishSettings,
  ComposerPolishSetInput,
  ModelTextGenerateResult,
  StudioRequest,
} from "@omp-studio/studio-protocol";
import { StudioHostError } from "@omp-studio/studio-host";
import {
  buildPolishRequest,
  cleanPolishMessages,
  DEFAULT_POLISH_SYSTEM_PROMPT,
  parseComposerPolishResponse,
  polishModelOptions,
  readComposerPolishConfig,
  writeComposerPolishConfig,
} from "../composer-polish.js";
import { hostText } from "../locale.js";
import { clientError, unavailableError, type FacadeContext } from "./shared.js";

const QUERY_NAMES: ReadonlySet<QueryName> = new Set(["composer.polish.get"]);
const COMMAND_NAMES: ReadonlySet<CommandName> = new Set(["composer.polish.set", "composer.polish.run"]);

function parseModel(value: unknown): ComposerPolishModel {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw clientError("INVALID_ARGUMENT", "Polish model must be { provider, id }");
  }
  const { provider, id } = value as Record<string, unknown>;
  if (typeof provider !== "string" || !provider.trim() || typeof id !== "string" || !id.trim()) {
    throw clientError("INVALID_ARGUMENT", "Polish model must include provider and id");
  }
  return { provider: provider.trim(), id: id.trim() };
}

/** Host-owned manual draft polish: config, model list and prompt assembly stay
 *  in Host; the Runtime only performs the generic text generation request. */
export class PolishFacade {

  readonly #context: FacadeContext;

  readonly #readModels: () => Promise<ModelConfigReadModel>;

  constructor(context: FacadeContext, readModels: () => Promise<ModelConfigReadModel>) {
    this.#context = context;
    this.#readModels = readModels;
  }

  handlesQuery(name: QueryName): boolean {
    return QUERY_NAMES.has(name);
  }

  handlesCommand(name: CommandName): boolean {
    return COMMAND_NAMES.has(name);
  }

  async query(request: ClientQueryRequest): Promise<ClientQueryResponse | undefined> {
    if (request.queryName !== "composer.polish.get") return undefined;
    const result = await this.#readSettings();
    return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
  }

  async command(request: ClientCommandRequest): Promise<ClientCommandAccepted | undefined> {
    if (request.commandName === "composer.polish.set") {
      const input = request.input as ComposerPolishSetInput;
      return this.#context.commandLocalTask(request, async () => {
        if (!input || typeof input !== "object" || typeof input.enabled !== "boolean") {
          throw clientError("INVALID_ARGUMENT", "composer.polish.set requires enabled");
        }
        const current = await readComposerPolishConfig();
        let model = current.model;
        if (input.model === null) model = undefined;
        else if (input.model !== undefined) {
          const candidate = parseModel(input.model);
          const options = polishModelOptions(await this.#readModels());
          const match = options.find(option => option.provider === candidate.provider && option.id === candidate.id);
          if (!match) {
            throw clientError("INVALID_ARGUMENT", hostText(
              `润色模型 ${candidate.provider}/${candidate.id} 不在当前已配置的供应商中。`,
              `Polish model ${candidate.provider}/${candidate.id} is not in the configured providers.`,
            ));
          }
          if (!match.available) {
            throw clientError("INVALID_ARGUMENT", match.reason ?? hostText("润色模型当前不可用。", "Polish model is unavailable."));
          }
          model = { provider: match.provider, id: match.id };
        }
        let systemPrompt = current.systemPrompt;
        if (input.systemPrompt === null) systemPrompt = undefined;
        else if (input.systemPrompt !== undefined) {
          if (typeof input.systemPrompt !== "string") {
            throw clientError("INVALID_ARGUMENT", "Polish system prompt must be a string or null");
          }
          const trimmed = input.systemPrompt.trim();
          if (!trimmed) {
            throw clientError("INVALID_ARGUMENT", hostText(
              "润色提示词不能为空；要恢复默认请使用恢复默认按钮。",
              "Polish prompt cannot be empty; use reset to restore the default.",
            ));
          }
          if (trimmed.length > 20_000) {
            throw clientError("INVALID_ARGUMENT", hostText("润色提示词过长。", "Polish prompt is too long."));
          }
          systemPrompt = trimmed === DEFAULT_POLISH_SYSTEM_PROMPT ? undefined : trimmed;
        }
        const next: ComposerPolishConfig = {
          enabled: input.enabled,
          ...(model === undefined ? {} : { model }),
          ...(systemPrompt === undefined ? {} : { systemPrompt }),
        };
        await writeComposerPolishConfig(next);
        return this.#readSettings();
      });
    }
    if (request.commandName === "composer.polish.run") {
      const input = request.input as ComposerPolishRunInput;
      return this.#context.commandLocalTask(request, () => this.#run(input));
    }
    return undefined;
  }

  async #readSettings(): Promise<ComposerPolishSettings> {
    const config = await readComposerPolishConfig();
    let models: ComposerPolishModelOption[] = [];
    let unavailableReason: string | undefined;
    if (!this.#context.options.models) {
      unavailableReason = hostText("Host 未接入模型配置适配器。", "Host model configuration is unavailable.");
    } else {
      try {
        models = polishModelOptions(await this.#readModels());
        if (models.length === 0) {
          unavailableReason = hostText(
            "没有已配置凭据并启用的文本模型，请先在模型配置中配置供应商。",
            "No configured text model is available. Configure a provider in model settings first.",
          );
        }
      } catch (error) {
        unavailableReason = error instanceof Error && error.message
          ? error.message
          : hostText("无法读取模型配置。", "Unable to read the model configuration.");
      }
    }
    const runtimeSupported = await this.#context.runtime.supportsCapability("model.text.generate");
    const customPrompt = config.systemPrompt?.trim();
    return {
      enabled: config.enabled,
      ...(config.model === undefined ? {} : { model: config.model }),
      systemPrompt: customPrompt || DEFAULT_POLISH_SYSTEM_PROMPT,
      defaultSystemPrompt: DEFAULT_POLISH_SYSTEM_PROMPT,
      systemPromptOverridden: Boolean(customPrompt && customPrompt !== DEFAULT_POLISH_SYSTEM_PROMPT),
      models,
      runtimeSupported,
      ...(unavailableReason === undefined ? {} : { unavailableReason }),
    };
  }

  async #run(raw: ComposerPolishRunInput): Promise<ComposerPolishResult> {
    if (!raw || typeof raw !== "object" || typeof raw.text !== "string" || !raw.text.trim()) {
      throw clientError("INVALID_ARGUMENT", "Polish requires non-empty text");
    }
    if (raw.text.length > 20_000) throw clientError("INVALID_ARGUMENT", "Draft is too long to polish");
    const input: ComposerPolishRunInput = {
      text: raw.text,
      messages: cleanPolishMessages(raw.messages),
    };
    const config = await readComposerPolishConfig();
    if (!config.enabled) throw clientError("INVALID_ARGUMENT", hostText("AI 润色未开启。", "AI polish is disabled."));
    if (!config.model) {
      throw clientError("INVALID_ARGUMENT", hostText("尚未选择润色模型。", "No polish model is selected."));
    }
    if (!await this.#context.runtime.supportsCapability("model.text.generate")) {
      throw clientError("CAPABILITY_UNAVAILABLE", hostText(
        "当前 Runtime 不支持 AI 润色，请升级 Runtime。",
        "This Runtime does not support AI polish. Upgrade the Runtime.",
      ));
    }
    const session = this.#context.runtime.runtimeSession();
    const snapshot = this.#context.runtime.currentSnapshotRef();
    if (!session || !snapshot) {
      throw unavailableError(hostText("AI 润色需要连接 Runtime", "AI polish requires a connected Runtime"));
    }
    const request = buildPolishRequest(input, config.systemPrompt);
    const receipt = await session.invoke({
      type: "studio.request",
      requestId: randomUUID() as StudioRequest["requestId"],
      runtimeEpoch: snapshot.runtimeEpoch,
      operation: {
        kind: "model.text.generate",
        provider: config.model.provider,
        id: config.model.id,
        system: request.system,
        prompt: request.prompt,
        maxTokens: request.maxTokens,
      },
    } as StudioRequest);
    if (receipt.status !== "completed") {
      const message = receipt.error?.message ?? hostText("润色模型调用失败。", "Polish model call failed.");
      if (receipt.error?.code && receipt.error.code !== "INTERNAL_ERROR") {
        throw new StudioHostError(receipt.error.code, message);
      }
      throw unavailableError(message);
    }
    const result = receipt.result as ModelTextGenerateResult;
    let parsed: ComposerPolishResult;
    try {
      parsed = parseComposerPolishResponse(result.text);
    } catch {
      throw clientError("UNAVAILABLE", hostText(
        "润色模型返回了无法解析的结果。",
        "The polish model returned an unparseable result.",
      ));
    }
    if (parsed.status === "polished" && parsed.text.trim() === input.text.trim()) {
      return { status: "unchanged", ...(parsed.reason ? { reason: parsed.reason } : {}) };
    }
    return parsed;
  }
}
