import type { AppConfig } from "@bg/core";
import {
  createModels,
  createProvider,
  type Model,
  type Models,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";

export interface Gateway {
  models: Models;
  model: Model<"openai-completions">;
}

/**
 * 单一 OpenAI 兼容网关（new-api）。所有请求走同一个 provider，
 * 不做多 provider 故障转移，也不需要模型目录。
 */
export function createGateway(cfg: AppConfig): Gateway {
  const samplingParams: Record<string, unknown> = {
    temperature: cfg.LLM_TEMPERATURE,
    top_p: cfg.LLM_TOP_P,
  };
  if (cfg.LLM_REASONING_EFFORT) {
    samplingParams.reasoning_effort = cfg.LLM_REASONING_EFFORT;
  }

  const model: Model<"openai-completions"> = {
    id: cfg.LLM_CHAT_MODEL,
    name: cfg.LLM_CHAT_MODEL,
    api: "openai-completions",
    provider: "gateway",
    baseUrl: cfg.LLM_BASE_URL,
    reasoning: false,
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: cfg.LLM_CONTEXT_WINDOW,
    maxTokens: cfg.LLM_MAX_TOKENS,
    compat: { supportsReasoningEffort: false },
    samplingParams,
  };

  const provider = createProvider({
    id: "gateway",
    name: "gateway",
    baseUrl: cfg.LLM_BASE_URL,
    auth: {
      apiKey: {
        name: "LLM gateway API key",
        resolve: async () => ({ auth: { apiKey: cfg.LLM_API_KEY }, source: "config" }),
      },
    },
    models: [model],
    api: openAICompletionsApi(),
  });

  const models = createModels();
  models.setProvider(provider);
  return { models, model };
}
