import type { AppConfig } from "./config.ts";

/** 文本 → 1024 维向量（qwen3-embedding，与旧库已有向量同一模型，不加指令前缀）。 */
export interface Embedder {
  embed(texts: string[]): Promise<number[][]>;
}

export function createOllamaEmbedder(cfg: Pick<AppConfig, "OLLAMA_BASE_URL" | "EMBEDDING_MODEL">): Embedder {
  return {
    async embed(texts) {
      if (texts.length === 0) return [];
      const res = await fetch(`${cfg.OLLAMA_BASE_URL}/api/embed`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: cfg.EMBEDDING_MODEL, input: texts }),
      });
      if (!res.ok) throw new Error(`Ollama embed ${res.status}: ${await res.text()}`);
      const body = (await res.json()) as { embeddings: number[][] };
      return body.embeddings;
    },
  };
}

/** pgvector 文本字面量 */
export function toVectorLiteral(v: readonly number[]): string {
  return `[${v.join(",")}]`;
}
