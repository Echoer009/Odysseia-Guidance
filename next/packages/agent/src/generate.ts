import type { ImageInput, TextGenerator } from "@bg/core";
import type { Message, Model, Models, Usage } from "@earendil-works/pi-ai";

export interface TextGeneratorDeps {
  models: Models;
  model: Model<any>;
}

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function toMessages(
  messages: { role: "user" | "assistant"; text: string; images?: ImageInput[] }[],
  model: Model<any>,
): Message[] {
  return messages.map((message): Message => {
    if (message.role === "user") {
      if (!message.images?.length) {
        return { role: "user", content: message.text, timestamp: Date.now() };
      }
      return {
        role: "user",
        content: [
          { type: "text", text: message.text },
          ...message.images.map((image) => ({ type: "image" as const, data: image.data, mimeType: image.mimeType })),
        ],
        timestamp: Date.now(),
      };
    }
    return {
      role: "assistant",
      content: [{ type: "text", text: message.text }],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: ZERO_USAGE,
      stopReason: "stop",
      timestamp: Date.now(),
    };
  });
}

/** 暖贴等一次性任务只做单轮补全，不经过 Agent 的工具循环。 */
export function createTextGenerator(deps: TextGeneratorDeps): TextGenerator {
  return {
    async generate({ system, messages, signal, temperature }): Promise<string> {
      const result = await deps.models.completeSimple(
        deps.model,
        { systemPrompt: system, messages: toMessages(messages, deps.model) },
        {
          signal,
          temperature,
          ...(temperature !== undefined ? { samplingParams: { temperature } } : {}),
        },
      );
      if (result.stopReason === "error") {
        throw new Error(result.errorMessage ?? "模型调用失败");
      }
      if (result.stopReason === "aborted") {
        throw new DOMException(result.errorMessage ?? "模型调用已中止", "AbortError");
      }
      return result.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("");
    },
  };
}
