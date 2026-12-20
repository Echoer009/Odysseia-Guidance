import { and, inArray, isNotNull, sql, type SQL } from "drizzle-orm";
import { chunks } from "@bg/db";
import type { Db } from "@bg/db";
import { toVectorLiteral, type Embedder } from "@bg/core";
import type { LexicalSearch } from "./lexical.ts";

export const RRF_K = 60;
export const DEFAULT_MAX_DISTANCE = 0.65;

export interface HybridChunkHit {
  id: number;
  documentId: number;
  text: string;
  /** 只来自词法检索的命中没有向量距离 */
  distance: number | null;
  score: number;
}

export interface HybridChunkOptions {
  query: string;
  /** 作用在 knowledge.chunks 上的额外条件 */
  filter?: SQL;
  topKVector?: number;
  topKFts?: number;
  rrfK?: number;
  maxDistance?: number;
}

/** 查询向量；Embedder 契约允许一次返回多条，这里只取一条。 */
export async function embedQuery(embedder: Embedder, query: string): Promise<string> {
  const vectors = await embedder.embed([query]);
  const vector = vectors[0];
  if (!vector) throw new Error("Embedder 没有返回查询向量");
  return toVectorLiteral(vector);
}

/** RRF 融合两路排名，返回按分数降序的 id。 */
export function fuseRrf(
  vector: { id: number }[],
  lexical: { id: number }[],
  rrfK = RRF_K,
): Map<number, number> {
  const scores = new Map<number, number>();
  vector.forEach((hit, index) => {
    scores.set(hit.id, (scores.get(hit.id) ?? 0) + 1 / (rrfK + index + 1));
  });
  lexical.forEach((hit, index) => {
    scores.set(hit.id, (scores.get(hit.id) ?? 0) + 1 / (rrfK + index + 1));
  });
  return scores;
}

/**
 * knowledge.chunks 的混合检索：向量 + 词法各自取 topK，RRF 融合。
 * 向量命中超过距离阈值直接丢弃；只有词法命中的块仍然保留（旧系统的行为）。
 */
export async function hybridChunkSearch(
  db: Db,
  embedder: Embedder,
  lexical: LexicalSearch,
  options: HybridChunkOptions,
): Promise<HybridChunkHit[]> {
  const {
    query,
    filter,
    topKVector = 20,
    topKFts = 20,
    rrfK = RRF_K,
    maxDistance,
  } = options;
  const vectorPending = (async () => {
    const vectorLiteral = await embedQuery(embedder, query);
    const distance = sql<number>`${chunks.embedding} <=> ${vectorLiteral}::halfvec`;
    const withinDistance =
      maxDistance === undefined
        ? undefined
        : sql`((${chunks.embedding} <=> ${vectorLiteral}::halfvec) <= ${maxDistance})`;
    return db
      .select({
        id: chunks.id,
        documentId: chunks.documentId,
        text: chunks.text,
        distance,
      })
      .from(chunks)
      .where(and(filter, isNotNull(chunks.embedding), withinDistance))
      .orderBy(distance)
      .limit(topKVector);
  })();

  // 两路互不依赖，向量查询等嵌入的同时就把 BM25 发出去了。
  const [vectorRows, lexicalRows] = await Promise.all([
    vectorPending,
    lexical.search("chunks", query, filter, topKFts),
  ]);
  const lexicalHits = lexicalRows.map((hit) => ({ id: hit.id }));
  if (vectorRows.length === 0 && lexicalHits.length === 0) return [];

  const vectorIds = new Set(vectorRows.map((row) => row.id));
  const missingIds = lexicalHits
    .map((hit) => hit.id)
    .filter((id) => !vectorIds.has(id));
  const extra =
    missingIds.length > 0
      ? await db
          .select({
            id: chunks.id,
            documentId: chunks.documentId,
            text: chunks.text,
          })
          .from(chunks)
          .where(inArray(chunks.id, missingIds))
      : [];
  const hitById = new Map<number, HybridChunkHit>();
  for (const row of vectorRows) {
    hitById.set(row.id, {
      id: row.id,
      documentId: row.documentId,
      text: row.text,
      distance: Number(row.distance),
      score: 0,
    });
  }
  for (const row of extra) {
    hitById.set(row.id, {
      id: row.id,
      documentId: row.documentId,
      text: row.text,
      distance: null,
      score: 0,
    });
  }

  const scores = fuseRrf(vectorRows, lexicalHits, rrfK);
  const hits: HybridChunkHit[] = [];
  for (const [id, score] of scores) {
    const hit = hitById.get(id);
    if (!hit) continue;
    hits.push({ ...hit, score });
  }
  hits.sort((a, b) => b.score - a.score || a.id - b.id);
  return hits;
}
