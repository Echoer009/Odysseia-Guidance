import { inArray, sql, type SQL } from "drizzle-orm";
import { documents } from "@bg/db";
import type { Db } from "@bg/db";
import { logger, type DiscordPort, type Embedder, type ReplyInput } from "@bg/core";
import type { LexicalSearch } from "./lexical.ts";
import { DEFAULT_MAX_DISTANCE, hybridChunkSearch, RRF_K } from "./retrieval.ts";
import {
  formatDate,
  readString,
  stripTitlePrefix,
  toDate,
  truncate,
  type SearchResult,
} from "./shared.ts";

export interface ForumFilters {
  guildId: string;
  categoryName?: string;
  authorId?: string;
  startDate?: string;
  endDate?: string;
}

export interface ForumSearchDeps {
  db: Db;
  discord: DiscordPort;
  embedder: Embedder;
  lexical: LexicalSearch;
}

function dayBoundary(value: string, endOfDay: boolean): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`日期格式应为 YYYY-MM-DD：${value}`);
  }
  return `${value}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}+08:00`;
}

/** 支持旧模型传来的 `@某人` / `<@123>` 形式。 */
export function normalizeAuthorId(value: string): string {
  const match = value.match(/\d+/);
  if (!match) throw new Error(`author_id 不是有效的 Discord ID：${value}`);
  return match[0];
}

export function forumDocumentFilter(filters: ForumFilters): SQL {
  const conditions: SQL[] = [
    sql`d.kind in ('forum_thread', 'forum_post')`,
    sql`d.guild_id = ${filters.guildId}`,
  ];
  if (filters.categoryName) {
    const pattern = `%${filters.categoryName}%`;
    conditions.push(
      sql`((d.metadata ->> 'forumName') ilike ${pattern} or (d.metadata ->> 'categoryName') ilike ${pattern})`,
    );
  }
  if (filters.authorId) {
    conditions.push(sql`d.author_id = ${filters.authorId}`);
  }
  const createdAt = sql`coalesce((d.metadata ->> 'createdAt')::timestamptz, d.created_at)`;
  if (filters.startDate) {
    conditions.push(sql`${createdAt} >= ${dayBoundary(filters.startDate, false)}`);
  }
  if (filters.endDate) {
    conditions.push(sql`${createdAt} <= ${dayBoundary(filters.endDate, true)}`);
  }
  return sql`document_id in (select d.id from knowledge.documents d where ${sql.join(conditions, sql` and `)})`;
}

function forumUrl(guildId: string, threadId: string): string {
  return `https://discord.com/channels/${guildId}/${threadId}`;
}

async function searchForumIndex(
  deps: ForumSearchDeps,
  query: string,
  filters: ForumFilters,
): Promise<SearchResult[]> {
  const hits = await hybridChunkSearch(deps.db, deps.embedder, deps.lexical, {
    query,
    filter: forumDocumentFilter(filters),
    maxDistance: DEFAULT_MAX_DISTANCE,
  });
  if (hits.length === 0) return [];

  const documentIds = [...new Set(hits.map((hit) => hit.documentId))];
  const rows = await deps.db
    .select({
      id: documents.id,
      guildId: documents.guildId,
      externalId: documents.externalId,
      threadId: documents.threadId,
      authorId: documents.authorId,
      title: documents.title,
      createdAt: documents.createdAt,
      metadata: documents.metadata,
    })
    .from(documents)
    .where(inArray(documents.id, documentIds));
  const byId = new Map(rows.map((row) => [row.id, row]));

  // 同一帖子的多个块只保留分数最高的一块，但片段用这块的实际命中内容。
  const bestByThread = new Map<string, SearchResult>();
  for (const hit of hits) {
    const doc = byId.get(hit.documentId);
    const threadId = doc?.threadId;
    if (!doc || !threadId) continue;

    const previous = bestByThread.get(threadId);
    if (previous && previous.score >= hit.score) continue;

    const metadata = doc.metadata as Record<string, unknown> | null;
    const title = doc.title ?? `帖子 ${threadId}`;
    const url =
      readString(metadata, "url") ??
      (doc.externalId && doc.externalId !== threadId
        ? `${forumUrl(filters.guildId, threadId)}/${doc.externalId}`
        : forumUrl(filters.guildId, threadId));
    const snippet = truncate(
      stripTitlePrefix(hit.text, doc.title).replace(/\s+/g, " ").trim(),
      220,
    );
    bestByThread.set(threadId, {
      source: "index",
      threadId,
      title,
      snippet,
      url,
      author: readString(metadata, "authorName") ?? doc.authorId ?? "未知作者",
      createdAt: toDate(metadata?.createdAt, doc.createdAt),
      score: hit.score,
    });
  }

  return [...bestByThread.values()].sort((a, b) => b.score - a.score);
}

interface DiscordForumResult extends SearchResult {
  dedupeKey: string;
}

async function searchForumDiscord(
  discord: DiscordPort,
  filters: ForumFilters,
  query: string,
): Promise<DiscordForumResult[]> {
  // 官方搜索不支持按论坛名过滤，作者和起始日期能下推的就下推，保持两路口径一致。
  const hits = await discord.searchMessages(filters.guildId, {
    content: query,
    sortBy: "relevance",
    limit: 25,
    authorIds: filters.authorId ? [filters.authorId] : undefined,
    after: filters.startDate ? new Date(dayBoundary(filters.startDate, false)) : undefined,
  });
  return hits
    .filter((hit) => hit.url.length > 0)
    .map((hit) => {
      const threadId = hit.threadName ? hit.channelId : undefined;
      return {
        source: "discord" as const,
        threadId,
        title: hit.threadName ?? `频道 ${hit.channelId} 的消息`,
        snippet: truncate(hit.content.replace(/\s+/g, " ").trim(), 220),
        url: hit.url,
        author: hit.authorName,
        createdAt: hit.createdAt,
        score: 0,
        dedupeKey: threadId ? `thread:${threadId}` : `message:${hit.messageId}`,
      };
    });
}

/** 两路结果按帖子/消息去重；同一帖子两路都命中时 RRF 分数相加，自然排更前。 */
export function fuseForumResults(
  indexResults: SearchResult[],
  discordResults: DiscordForumResult[],
  rrfK = RRF_K,
): SearchResult[] {
  const merged = new Map<string, SearchResult>();
  indexResults.forEach((result, index) => {
    const key = `thread:${result.threadId}`;
    merged.set(key, { ...result, score: 1 / (rrfK + index + 1) });
  });
  discordResults.forEach((result, index) => {
    const score = 1 / (rrfK + index + 1);
    const previous = merged.get(result.dedupeKey);
    if (previous) {
      previous.score += score;
      return;
    }
    const { dedupeKey: _key, ...rest } = result;
    merged.set(result.dedupeKey, { ...rest, score });
  });
  return [...merged.values()].sort(
    (a, b) => b.score - a.score || b.createdAt.getTime() - a.createdAt.getTime(),
  );
}

export function formatForumResults(results: SearchResult[]): string {
  if (results.length === 0) {
    return "没有找到相关帖子。请不要编造帖子标题或链接，可以换个关键词或筛选条件再搜。";
  }
  const lines = [`找到 ${results.length} 条相关帖子：`];
  results.forEach((result, index) => {
    lines.push(
      `${index + 1}. ${result.title}\n` +
        `   作者: ${result.author} | 时间: ${formatDate(result.createdAt)}\n` +
        `   链接: ${result.url}\n` +
        `   摘要: ${result.snippet || "（无摘要）"}`,
    );
  });
  lines.push("回复时请原样使用上面的链接，不要编造帖子或链接。");
  return lines.join("\n");
}

export async function searchForum(
  deps: ForumSearchDeps,
  input: ReplyInput,
  query: string,
  options: {
    categoryName?: string;
    authorId?: string;
    startDate?: string;
    endDate?: string;
    limit: number;
  },
): Promise<{ results: SearchResult[]; text: string }> {
  const guildId = input.guildId;
  if (!guildId) throw new Error("论坛搜索只能在服务器中使用");

  const filters: ForumFilters = {
    guildId,
    categoryName: options.categoryName?.trim() || undefined,
    authorId: options.authorId ? normalizeAuthorId(options.authorId) : undefined,
    startDate: options.startDate || undefined,
    endDate: options.endDate || undefined,
  };

  // 两路互相独立：索引挂了还能用 Discord 搜索，反之亦然。
  const [indexResults, discordResults] = await Promise.all([
    searchForumIndex(deps, query, filters).catch((error: unknown) => {
      logger.warn({ err: error }, "论坛索引检索失败");
      return undefined;
    }),
    searchForumDiscord(deps.discord, filters, query).catch((error: unknown) => {
      logger.warn({ err: error }, "Discord 论坛消息搜索失败");
      return undefined;
    }),
  ]);

  if (!indexResults && !discordResults) {
    throw new Error("论坛索引检索和 Discord 消息搜索都失败了，请稍后再试");
  }

  const results = fuseForumResults(indexResults ?? [], discordResults ?? []).slice(
    0,
    options.limit,
  );
  return { results, text: formatForumResults(results) };
}
