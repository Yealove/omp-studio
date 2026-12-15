import { randomUUID } from "node:crypto";
import type {
  ClientCommandAccepted,
  ClientCommandRequest,
  ClientQueryRequest,
  ClientQueryResponse,
  CommandInput,
  CommandName,
  ModelConfigReadModel,
  QueryName,
} from "@omp-studio/client-contract";
import type {
  ComposerPreflightCheckInput,
  ComposerPreflightModel,
  ComposerPreflightModelOption,
  ComposerPreflightResult,
  ComposerPreflightSettings,
  ComposerPreflightSetInput,
  ModelTextGenerateResult,
  StudioRequest,
} from "@omp-studio/studio-protocol";
import { StudioHostError } from "@omp-studio/studio-host";
import {
  buildPreflightRequest,
  cleanPreflightMessages,
  parseComposerPreflightResponse,
  preflightModelOptions,
  readComposerPreflightConfig,
  writeComposerPreflightConfig,
} from "../composer-preflight.js";
import { hostText } from "../locale.js";
import { clientError, unavailableError, type FacadeContext } from "./shared.js";

const QUERY_NAMES: ReadonlySet<QueryName> = new Set(["composer.preflight.get"]);
const COMMAND_NAMES: ReadonlySet<CommandName> = new Set(["composer.preflight.set", "composer.preflight.check"]);

function parseModel(value: unknown): ComposerPreflightModel {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw clientError("INVALID_ARGUMENT", "Preflight model must be { provider, id }");
  }
  const { provider, id } = value as Record<string, unknown>;
  if (typeof provider !== "string" || !provider.trim() || typeof id !== "string" || !id.trim()) {
    throw clientError("INVALID_ARGUMENT", "Preflight model must include provider and id");
  }
  return { provider: provider.trim(), id: id.trim() };
}

/** Host-owned send-time preflight: config, model list and prompt assembly stay
 *  in Host; the Runtime only performs the generic text generation request. */
export class PreflightFacade {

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
    if (request.queryName !== "composer.preflight.get") return undefined;
    const result = await this.#readSettings();
    return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
  }

  async command(request: ClientCommandRequest): Promise<ClientCommandAccepted | undefined> {
    if (request.commandName === "composer.preflight.set") {
      const input = request.input as ComposerPreflightSetInput;
      return this.#context.commandLocalTask(request, async () => {
        if (!input || typeof input !== "object" || typeof input.enabled !== "boolean") {
          throw clientError("INVALID_ARGUMENT", "composer.preflight.set requires enabled");
        }
        const current = await readComposerPreflightConfig();
        let model = current.model;
        if (input.model === null) model = undefined;
        else if (input.model !== undefined) {
          const candidate = parseModel(input.model);
          const options = preflightModelOptions(await this.#readModels());
          const match = options.find(option => option.provider === candidate.provider && option.id === candidate.id);
          if (!match) {
            throw clientError("INVALID_ARGUMENT", hostText(
              `预检模型 ${candidate.provider}/${candidate.id} 不在当前已配置的供应商中。`,
              `Preflight model ${candidate.provider}/${candidate.id} is not in the configured providers.`,
            ));
          }
          if (!match.available) {
            throw clientError("INVALID_ARGUMENT", match.reason ?? hostText("预检模型当前不可用。", "Preflight model is unavailable."));
          }
          model = { provider: match.provider, id: match.id };
        }
        await writeComposerPreflightConfig({ enabled: input.enabled, ...(model === undefined ? {} : { model }) });
        return this.#readSettings();
      });
    }
    if (request.commandName === "composer.preflight.check") {
      const input = request.input as ComposerPreflightCheckInput;
      return this.#context.commandLocalTask(request, () => this.#check(input));
    }
    return undefined;
  }

  async #readSettings(): Promise<ComposerPreflightSettings> {
    const config = await readComposerPreflightConfig();
    let models: ComposerPreflightModelOption[] = [];
    let unavailableReason: string | undefined;
    if (!this.#context.options.models) {
      unavailableReason = hostText("Host 未接入模型配置适配器。", "Host model configuration is unavailable.");
    } else {
      try {
        models = preflightModelOptions(await this.#readModels());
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
    return {
      enabled: config.enabled,
      ...(config.model === undefined ? {} : { model: config.model }),
      models,
      runtimeSupported,
      ...(unavailableReason === undefined ? {} : { unavailableReason }),
    };
  }

  async #check(raw: ComposerPreflightCheckInput): Promise<ComposerPreflightResult> {
    if (!raw || typeof raw !== "object" || typeof raw.text !== "string" || !raw.text.trim()) {
      throw clientError("INVALID_ARGUMENT", "Preflight check requires non-empty text");
    }
    if (raw.text.length > 20_000) throw clientError("INVALID_ARGUMENT", "Preflight draft is too long");
    const input: ComposerPreflightCheckInput = {
      text: raw.text,
      messages: cleanPreflightMessages(raw.messages),
    };
    const config = await readComposerPreflightConfig();
    if (!config.enabled) throw clientError("INVALID_ARGUMENT", hostText("发送前检查未开启。", "Preflight check is disabled."));
    if (!config.model) {
      throw clientError("INVALID_ARGUMENT", hostText("尚未选择预检模型。", "No preflight model is selected."));
    }
    if (!await this.#context.runtime.supportsCapability("model.text.generate")) {
      throw clientError("CAPABILITY_UNAVAILABLE", hostText(
        "当前 Runtime 不支持发送前检查，请升级 Runtime。",
        "This Runtime does not support preflight checks. Upgrade the Runtime.",
      ));
    }
    const session = this.#context.runtime.runtimeSession();
    const snapshot = this.#context.runtime.currentSnapshotRef();
    if (!session || !snapshot) {
      throw unavailableError(hostText("发送前检查需要连接 Runtime", "Preflight check requires a connected Runtime"));
    }
    const request = buildPreflightRequest(input);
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
      const message = receipt.error?.message ?? hostText("预检模型调用失败。", "Preflight model call failed.");
      if (receipt.error?.code && receipt.error.code !== "INTERNAL_ERROR") {
        throw new StudioHostError(receipt.error.code, message);
      }
      throw unavailableError(message);
    }
    const result = receipt.result as ModelTextGenerateResult;
    try {
      return parseComposerPreflightResponse(result.text);
    } catch {
      throw clientError("UNAVAILABLE", hostText(
        "预检模型返回了无法解析的结果。",
        "The preflight model returned an unparseable result.",
      ));
    }
  }
}
