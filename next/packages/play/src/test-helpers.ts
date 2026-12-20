import type { Embedder, ImageInput, TextGenerator } from "@bg/core";
import type { Db } from "@bg/db";
import { createPlay, type PlayService } from "./service.ts";
import type { PlayDeps } from "./types.ts";

export const NOW = new Date("2026-01-01T04:00:00Z");

export const IMAGE: ImageInput = {
  data: "aGVsbG8=",
  mimeType: "image/png",
};

export const PERSONA = [
  "<character>",
  "<core_identity>",
  "名称: 类脑娘",
  "社区背景: 类脑是一个nsfw的airp社区",
  "</core_identity>",
  "<behavioral_guidelines>",
  "原来的行为准则",
  "</behavioral_guidelines>",
  "</character>",
].join("\n");

/** 1024 维固定向量；所有文本同向量，让检索稳定命中。 */
export function fixedEmbedder(): Embedder {
  const vector = [1, 0];
  return {
    async embed(texts) {
      return texts.map(() =>
        Array.from({ length: 1024 }, (_, index) => vector[index] ?? 0),
      );
    },
  };
}

export interface ScriptedGenerator extends TextGenerator {
  requests: Parameters<TextGenerator["generate"]>[0][];
}

export function scriptedGenerator(responses: string[]): ScriptedGenerator {
  const requests: Parameters<TextGenerator["generate"]>[0][] = [];
  let index = 0;
  return {
    requests,
    async generate(request) {
      requests.push(request);
      const response = responses[index];
      index += 1;
      return response ?? "";
    },
  };
}

export function makePlay(
  db: Db,
  overrides: Partial<PlayDeps> = {},
): PlayService {
  return createPlay({
    db,
    embedder: fixedEmbedder(),
    generator: scriptedGenerator(["好"]),
    persona: async () => ({ prompt: PERSONA }),
    responseImage: async () => undefined,
    identity: { botName: "类脑娘", currencyName: "类脑币" },
    ...overrides,
  });
}
