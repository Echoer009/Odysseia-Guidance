import { inArray, sql } from "drizzle-orm";
import { documents } from "@bg/db";
import type { Db } from "@bg/db";
import type { Embedder } from "@bg/core";
import type { LexicalSearch } from "./lexical.ts";
import { hybridChunkSearch } from "./retrieval.ts";
import { readString, stripTitlePrefix, type SearchOutcome } from "./shared.ts";

export interface WorldBookSearchDeps {
  db: Db;
  embedder: Embedder;
  lexical: LexicalSearch;
}

const EXCLUDED_FIELDS = [
  "discord_id",
  "discord_number_id",
  "uploaded_by",
  "uploaded_by_name",
  "update_target_id",
  "purchase_info",
  "item_id",
  "price",
];

function isEmptyValue(value: unknown): boolean {
  if (!value) return true;
  if (typeof value === "string") return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value).length === 0;
  return false;
}

/** 复刻旧 prompt_service 对 JSON / 非 JSON 内容的字段过滤。 */
export function filterEntryContent(content: string): string | undefined {
  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch {
    json = undefined;
  }

  if (json && typeof json === "object" && !Array.isArray(json)) {
    const filtered: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(json)) {
      if (EXCLUDED_FIELDS.includes(key)) continue;
      if (typeof value === "string" && value.trim() === "未提供") continue;
      if (isEmptyValue(value)) continue;
      filtered[key] = value;
    }
    return Object.keys(filtered).length > 0
      ? JSON.stringify(filtered, null, 2)
      : undefined;
  }

  const lines: string[] = [];
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "未提供") continue;
    if (EXCLUDED_FIELDS.some((field) => trimmed.startsWith(field))) continue;
    if (trimmed.includes(":")) {
      const [, value] = trimmed.split(/:(.*)/s);
      if (value !== undefined && value.trim() === "") continue;
    }
    lines.push(line);
  }
  return lines.length > 0 ? lines.join("\n") : undefined;
}

export function formatWorldBookEntries(
  entries: {
    content: string;
    relevance: number;
    category?: string;
    source?: string;
  }[],
): string {
  const formatted: string[] = [];
  entries.forEach((entry, index) => {
    const content = filterEntryContent(entry.content);
    if (!content) return;
    const meta = [`相关性: ${(Math.max(0, entry.relevance) * 100).toFixed(2)}%`];
    if (entry.category) meta.push(`分类: ${entry.category}`);
    if (entry.source) meta.push(`来源: ${entry.source}`);
    formatted.push(`\n\n--- 搜索结果 ${index + 1} ---\n[${meta.join(" | ")}]\n${content}`);
  });

  if (formatted.length === 0) {
    return "社区知识库里没有找到相关条目。请不要编造，可以换个关键词再搜。";
  }
  return (
    "这是一些相关的记忆，可能与当前对话相关，也可能不相关。请你酌情参考：\n" +
    `<world_book_context>${formatted.join("")}\n\n</world_book_context>`
  );
}

export async function searchWorldBook(
  deps: WorldBookSearchDeps,
  query: string,
): Promise<SearchOutcome> {
  const hits = await hybridChunkSearch(deps.db, deps.embedder, deps.lexical, {
    query,
    filter: sql`document_id in (select d.id from knowledge.documents d where d.kind in ('general', 'member'))`,
    topKVector: 20,
    topKFts: 20,
  });
  if (hits.length === 0) {
    return { text: formatWorldBookEntries([]), results: [] };
  }

  const documentIds = [...new Set(hits.slice(0, 5).map((hit) => hit.documentId))];
  const rows = await deps.db
    .select({
      id: documents.id,
      title: documents.title,
      metadata: documents.metadata,
    })
    .from(documents)
    .where(inArray(documents.id, documentIds));
  const byId = new Map(rows.map((row) => [row.id, row]));

  const entries = hits.slice(0, 5).flatMap((hit) => {
    const doc = byId.get(hit.documentId);
    if (!doc) return [];
    const metadata = doc.metadata as Record<string, unknown> | null;
    return [
      {
        content: stripTitlePrefix(hit.text, doc.title),
        relevance: hit.score,
        category: readString(metadata, "category"),
        source: readString(metadata, "source"),
      },
    ];
  });

  return {
    text: formatWorldBookEntries(entries),
    results: entries.map((entry) => ({ content: entry.content, relevance: entry.relevance })),
  };
}
