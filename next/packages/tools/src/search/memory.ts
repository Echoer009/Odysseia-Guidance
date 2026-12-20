import { desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { conversationBlocks } from "@bg/db";
import type { Db } from "@bg/db";
import type { Embedder } from "@bg/core";
import type { LexicalSearch } from "./lexical.ts";
import { DEFAULT_MAX_DISTANCE, embedQuery, fuseRrf } from "./retrieval.ts";
import type { SearchOutcome } from "./shared.ts";

export interface MemorySearchDeps {
  db: Db;
  embedder: Embedder;
  lexical: LexicalSearch;
}

const RRF_K = 60;
const TOP_K = 10;

function timeDescription(start: Date, now: Date): string {
  const deltaSeconds = (now.getTime() - start.getTime()) / 1000;
  const day = (date: Date) => Math.floor((date.getTime() + 8 * 3600_000) / 86_400_000);
  const days = day(now) - day(start);

  if (deltaSeconds < 60) return "刚刚";
  if (deltaSeconds < 3600) return `${Math.floor(deltaSeconds / 60)}分钟前`;
  if (days === 0) return `${Math.floor(deltaSeconds / 3600)}小时前`;
  if (days === 1) return "昨天";
  if (days === 2) return "前天";
  if (days < 7) return `${days}天前`;
  if (days < 14) return "上周";
  if (days < 30) return `${Math.floor(days / 7)}周前`;
  if (days < 60) return "上个月";
  if (days < 90) return "2个月前";
  if (days < 365) return `${Math.floor(days / 30)}个月前`;
  return `${Math.floor(days / 365)}年前`;
}

export function formatMemoryBlocks(
  blocks: { conversationText: string; startTime: Date }[],
  now: Date,
): string {
  if (blocks.length === 0) {
    return "没有找到与该用户相关的历史对话记忆。";
  }
  return blocks
    .map(
      (block) =>
        `--- [${timeDescription(block.startTime, now)}的对话] ---\n${block.conversationText}`,
    )
    .join("\n\n");
}

/**
 * 对话记忆 RAG：只查当前用户，排除仍在上下文里的最新块；
 * 向量 + 词法 RRF 融合后取 1 块，和旧 ConversationMemorySearchService 一致。
 */
export async function searchMemory(
  deps: MemorySearchDeps,
  userId: string,
  query: string,
  now: Date,
): Promise<SearchOutcome> {
  const latestRows = await deps.db
    .select({ id: conversationBlocks.id })
    .from(conversationBlocks)
    .where(eq(conversationBlocks.discordId, userId))
    .orderBy(desc(conversationBlocks.id))
    .limit(2);
  // 最新块通常还在当前上下文里，排除它；但只有一块时那是唯一记忆，仍应返回。
  const latestId = latestRows.length > 1 ? latestRows[0]?.id : undefined;

  const filter: SQL = latestId
    ? sql`discord_id = ${userId} and id <> ${latestId}`
    : sql`discord_id = ${userId}`;

  const vectorLiteral = await embedQuery(deps.embedder, query);
  const distance = sql<number>`${conversationBlocks.embedding} <=> ${vectorLiteral}::halfvec`;
  const vectorRows = await deps.db
    .select({
      id: conversationBlocks.id,
      distance,
    })
    .from(conversationBlocks)
    .where(
      sql`${filter} and ${conversationBlocks.embedding} is not null and ((${conversationBlocks.embedding} <=> ${vectorLiteral}::halfvec) <= ${DEFAULT_MAX_DISTANCE})`,
    )
    .orderBy(distance)
    .limit(TOP_K);

  const lexicalHits = await deps.lexical.search(
    "conversation_blocks",
    query,
    filter,
    TOP_K,
  );
  if (vectorRows.length === 0 && lexicalHits.length === 0) {
    return { text: formatMemoryBlocks([], now), results: [] };
  }

  const scores = fuseRrf(vectorRows, lexicalHits, RRF_K);
  const rankedIds = [...scores.entries()]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .map(([id]) => id);
  const topIds = rankedIds.slice(0, 1);

  const rows = await deps.db
    .select({
      id: conversationBlocks.id,
      conversationText: conversationBlocks.conversationText,
      startTime: conversationBlocks.startTime,
      endTime: conversationBlocks.endTime,
    })
    .from(conversationBlocks)
    .where(inArray(conversationBlocks.id, topIds));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const blocks = topIds
    .map((id) => byId.get(id))
    .filter((row): row is NonNullable<typeof row> => row !== undefined);

  return {
    text: formatMemoryBlocks(blocks, now),
    results: blocks.map((block) => ({
      id: block.id,
      conversationText: block.conversationText,
      startTime: block.startTime,
      endTime: block.endTime,
    })),
  };
}
