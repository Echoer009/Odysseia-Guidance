import { createHash } from "node:crypto";
import { splitChunks, type ForumChannelInfo, type ForumThreadInfo, type Snowflake } from "@bg/core";

export type ForumPostReason = "owner" | "pinned" | "link" | "file";

export interface DocumentDraft {
  kind: "forum_thread" | "forum_post";
  externalId: Snowflake;
  guildId: Snowflake;
  channelId: Snowflake;
  threadId: Snowflake;
  authorId: Snowflake;
  title: string;
  content: string;
  metadata: Record<string, unknown>;
}

export interface PostSource {
  messageId: Snowflake;
  guildId: Snowflake;
  forumId: Snowflake;
  threadId: Snowflake;
  threadTitle: string;
  authorId: Snowflake;
  authorName: string;
  content: string;
  createdAt: Date;
  url: string;
}

/**
 * Postgres 的 text 列不接受 NUL（0x00），Discord 历史里偶尔会带进来，
 * 单条就会让整篇文档写入失败。入库前统一剔除。
 */
export function stripNul(value: string): string {
  return value.replace(/\u0000/g, "");
}

/** 帖子标题里的换行会污染块文本与检索结果。 */
export function cleanTitle(title: string): string {
  return stripNul(title).replace(/[\r\n]+/g, " ").trim();
}

/** 内容相同就不重新切块/向量化；标题参与哈希是因为块文本带标题前缀。 */
export function contentHash(title: string, content: string): string {
  return createHash("sha256").update(`${title}\n${content}`).digest("hex");
}

/** 每个块的文本前缀加上帖子标题，检索时模型能看到上下文。 */
export function chunkDocument(title: string, content: string): string[] {
  return splitChunks(content).map((chunk) => `${title}\n${chunk}`);
}

export function buildThreadDocument(
  thread: ForumThreadInfo,
  forum: ForumChannelInfo,
  authorName: string,
  content: string,
): DocumentDraft {
  const title = cleanTitle(thread.title);
  return {
    kind: "forum_thread",
    externalId: thread.id,
    guildId: thread.guildId,
    channelId: forum.id,
    threadId: thread.id,
    authorId: thread.ownerId,
    title,
    content: stripNul(content),
    metadata: {
      tags: thread.tags,
      forumName: forum.name,
      categoryName: forum.categoryName ?? "",
      authorName,
      createdAt: thread.createdAt.toISOString(),
      messageCount: thread.messageCount,
      contentHash: contentHash(title, content),
    },
  };
}

export function buildPostDocument(source: PostSource, reason: ForumPostReason): DocumentDraft {
  const title = cleanTitle(source.threadTitle);
  return {
    kind: "forum_post",
    externalId: source.messageId,
    guildId: source.guildId,
    channelId: source.forumId,
    threadId: source.threadId,
    authorId: source.authorId,
    title,
    content: stripNul(source.content),
    metadata: {
      reason,
      authorName: source.authorName,
      createdAt: source.createdAt.toISOString(),
      url: source.url,
      contentHash: contentHash(title, source.content),
    },
  };
}
