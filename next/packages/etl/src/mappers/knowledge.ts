import type { chunks, documents, memberTurns, pendingSubmissions } from "@bg/db";
import type { Row } from "../types.ts";
import {
  asNumber,
  asString,
  embeddingString,
  jsonObject,
  parseJson,
  parseTimestamp,
  requireString,
} from "./values.ts";

export const DOC_ID_OFFSET: Record<string, number> = {
  general: 1_000_000,
  member: 2_000_000,
  tutorial: 3_000_000,
  forum_thread: 4_000_000,
};

export const CHUNK_ID_OFFSET: Record<string, number> = {
  general: 5_000_000,
  member: 6_000_000,
  tutorial: 7_000_000,
  forum_thread: 8_000_000,
};

function profileFromContent(value: unknown): Record<string, string> {
  const content = jsonObject(value);
  const profile: Record<string, string> = {};
  for (const [key, entry] of Object.entries(content)) {
    if (
      typeof entry === "string" ||
      typeof entry === "number" ||
      typeof entry === "boolean"
    ) {
      profile[key] = String(entry);
    }
  }
  return profile;
}

function memberDiscordId(row: Row): string | null {
  const source = jsonObject(row["source_metadata"]);
  const contentJson = row["content_json"] ?? source["content_json"];
  const profile = profileFromContent(contentJson);
  return (
    asString(row["discord_id"]) ??
    profile["discord_id"] ??
    asString(source["discord_number_id"])
  );
}

export function mapGeneralDocument(row: Row): typeof documents.$inferInsert {
  const id = asNumber(row["id"]);
  return {
    id: DOC_ID_OFFSET.general! + id,
    kind: "general",
    externalId: requireString(row["external_id"], "external_id"),
    title: asString(row["title"]),
    content: requireString(row["full_text"], "full_text"),
    metadata: { sourceMetadata: parseJson(row["source_metadata"]) },
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
    updatedAt: parseTimestamp(row["updated_at"]) ?? undefined,
  };
}

export function mapMemberDocument(row: Row): typeof documents.$inferInsert {
  const id = asNumber(row["id"]);
  const source = jsonObject(row["source_metadata"]);
  const contentJson = row["content_json"] ?? source["content_json"];
  const profile = profileFromContent(contentJson);
  const discordId = memberDiscordId(row);

  return {
    id: DOC_ID_OFFSET.member! + id,
    kind: "member",
    externalId: requireString(row["external_id"], "external_id"),
    authorId: discordId,
    title: asString(row["title"]),
    content: requireString(row["full_text"], "full_text"),
    metadata: {
      profile: discordId ? { ...profile, discord_id: discordId } : profile,
      sourceMetadata: source,
      personalSummary: row["personal_summary"] ?? null,
      messageCount: asNumber(row["personal_message_count"]),
      status: asString(source["status"]),
    },
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
    updatedAt: parseTimestamp(row["updated_at"]) ?? undefined,
  };
}

/**
 * 旧 member_profiles.history（{role, parts, timestamp} 数组）拆成逐条 turn。
 * 时间戳缺失时退回档案的 updated_at，保持旧对话的相对顺序。
 */
export function mapMemberTurns(
  row: Row,
): (typeof memberTurns.$inferInsert)[] {
  const userId = memberDiscordId(row);
  const history = parseJson(row["history"]);
  if (!userId || !Array.isArray(history)) return [];
  const fallback =
    parseTimestamp(row["updated_at"]) ?? parseTimestamp(row["created_at"]);

  return history.map((entry) => {
    const turn = entry as {
      role?: unknown;
      parts?: unknown;
      text?: unknown;
      timestamp?: unknown;
    };
    return {
      userId,
      role: turn.role === "user" ? "user" : "assistant",
      text:
        typeof turn.text === "string"
          ? turn.text
          : Array.isArray(turn.parts)
            ? turn.parts.map(String).join("")
            : "",
      createdAt: parseTimestamp(turn.timestamp) ?? fallback ?? undefined,
    };
  });
}

export function mapTutorialDocument(row: Row): typeof documents.$inferInsert {
  const id = asNumber(row["id"]);
  return {
    id: DOC_ID_OFFSET.tutorial! + id,
    kind: "tutorial",
    externalId: String(id),
    authorId: asString(row["author_id"]),
    threadId: asString(row["thread_id"]),
    title: asString(row["title"]),
    content: requireString(row["original_content"], "original_content"),
    metadata: {
      category: asString(row["category"]),
      sourceUrl: asString(row["source_url"]),
      author: asString(row["author"]),
      tags: parseJson(row["tags"]) ?? [],
    },
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
    updatedAt: parseTimestamp(row["updated_at"]) ?? undefined,
  };
}

export function mapForumDocument(row: Row): typeof documents.$inferInsert {
  const id = asNumber(row["id"]);
  const threadId = requireString(row["thread_id"], "thread_id");
  const createdAt = parseTimestamp(row["created_at"]);
  return {
    id: DOC_ID_OFFSET.forum_thread! + id,
    kind: "forum_thread",
    externalId: threadId,
    guildId: asString(row["guild_id"]),
    channelId: asString(row["channel_id"]),
    threadId,
    authorId: asString(row["author_id"]),
    title: asString(row["thread_name"]),
    content: requireString(row["content"], "content"),
    metadata: {
      categoryName: asString(row["category_name"]),
      authorName: asString(row["author_name"]),
      sourceMetadata: parseJson(row["source_metadata"]),
      // 与索引器同一口径（ISO 字符串）；论坛搜索按它做日期过滤。
      createdAt: createdAt?.toISOString() ?? null,
    },
    createdAt: createdAt ?? undefined,
    updatedAt: parseTimestamp(row["updated_at"]) ?? undefined,
  };
}

export function mapGeneralChunk(row: Row): typeof chunks.$inferInsert {
  const id = asNumber(row["id"]);
  return {
    id: CHUNK_ID_OFFSET.general! + id,
    documentId: DOC_ID_OFFSET.general! + asNumber(row["document_id"]),
    chunkIndex: asNumber(row["chunk_index"]),
    text: requireString(row["chunk_text"], "chunk_text"),
    embedding: embeddingString(row["qwen_embedding"]),
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
  };
}

export function mapMemberChunk(row: Row): typeof chunks.$inferInsert {
  const id = asNumber(row["id"]);
  return {
    id: CHUNK_ID_OFFSET.member! + id,
    documentId: DOC_ID_OFFSET.member! + asNumber(row["profile_id"]),
    chunkIndex: asNumber(row["chunk_index"]),
    text: requireString(row["chunk_text"], "chunk_text"),
    embedding: embeddingString(row["qwen_embedding"]),
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
  };
}

export function mapTutorialChunk(row: Row): typeof chunks.$inferInsert {
  const id = asNumber(row["id"]);
  return {
    id: CHUNK_ID_OFFSET.tutorial! + id,
    documentId: DOC_ID_OFFSET.tutorial! + asNumber(row["document_id"]),
    chunkIndex: asNumber(row["chunk_order"]),
    text: requireString(row["chunk_text"], "chunk_text"),
    embedding: embeddingString(row["qwen_embedding"]),
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
  };
}

/** 论坛帖没有分块表；把首楼作为单块，保留旧的整帖向量。 */
export function mapForumChunk(row: Row): typeof chunks.$inferInsert {
  const id = asNumber(row["id"]);
  return {
    id: CHUNK_ID_OFFSET.forum_thread! + id,
    documentId: DOC_ID_OFFSET.forum_thread! + id,
    chunkIndex: 0,
    text: requireString(row["content"], "content"),
    embedding: embeddingString(row["qwen_embedding"]),
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
  };
}

export function mapPendingSubmission(
  row: Row,
): typeof pendingSubmissions.$inferInsert {
  return {
    id: asNumber(row["id"]),
    entryType: requireString(row["entry_type"], "entry_type"),
    data: jsonObject(row["data_json"]),
    messageId: requireString(row["message_id"], "message_id"),
    channelId: requireString(row["channel_id"], "channel_id"),
    guildId: requireString(row["guild_id"], "guild_id"),
    proposerId: requireString(row["proposer_id"], "proposer_id"),
    status: asString(row["status"]) ?? "pending",
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
    expiresAt: parseTimestamp(row["expires_at"]) ?? new Date(0),
  };
}
