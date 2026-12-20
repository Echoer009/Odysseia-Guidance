import { setTimeout as delay } from "node:timers/promises";
import {
  ChannelType,
  DiscordAPIError,
  Routes,
  type Client,
  type ForumChannel,
  type Guild,
  type MessageCreateOptions,
  type ThreadChannel,
} from "discord.js";
import type {
  DiscordPort,
  DiscordSearchHit,
  DiscordSearchQuery,
  ForumChannelInfo,
  ForumThreadInfo,
  HistoryMessage,
  MemberInfo,
  Snowflake,
  ThreadMessageHit,
} from "@bg/core";
import { toHistoryMessage } from "../inbound.ts";

const MAX_SEARCH_RETRIES = 3;

/** Discord 的 snowflake 纪元（2015-01-01T00:00:00Z）。 */
const DISCORD_EPOCH_MS = 1_420_070_400_000n;

const UNKNOWN_CHANNEL = 10003;
const UNKNOWN_MESSAGE = 10008;
const UNKNOWN_MEMBER = 10007;
const CANNOT_DM_USER = 50007;

/** 搜索响应里只需要读到的字段；202 时只有重试信息。 */
interface RawSearchMessage {
  id: Snowflake;
  channel_id: Snowflake;
  content: string;
  timestamp: string;
  author: {
    id: Snowflake;
    username: string;
    global_name?: string | null;
    bot?: boolean;
  };
}

/** GET /channels/{id}/messages 只读这些字段。 */
interface RawChannelMessage {
  id: Snowflake;
  content: string;
  timestamp: string;
  pinned?: boolean;
  embeds?: unknown[];
  attachments?: unknown[];
  author: {
    id: Snowflake;
    username: string;
    global_name?: string | null;
    bot?: boolean;
  };
}

interface RawSearchThread {
  id: Snowflake;
  name: string;
}

interface RawSearchBody {
  messages?: RawSearchMessage[][];
  threads?: RawSearchThread[];
  retry_after?: number;
  code?: number;
  message?: string;
  total_results?: number;
}

function isDiscordError(error: unknown, code: number): boolean {
  return error instanceof DiscordAPIError && error.code === code;
}

/** Discord 时间戳 → 同刻 snowflake，用作搜索的 min_id。 */
export function dateToSnowflake(date: Date): string {
  const offset = BigInt(date.getTime()) - DISCORD_EPOCH_MS;
  return (offset > 0n ? offset << 22n : 0n).toString();
}

/** 构造 guild 搜索的查询参数；空 content 不发送（纯过滤器搜索）。 */
export function buildSearchParams(query: DiscordSearchQuery): URLSearchParams {
  const params = new URLSearchParams();
  // bot 无法调用 /channels/{id}/messages/search，guild 端点默认不返回 NSFW 结果。
  params.set("include_nsfw", "true");
  if (query.content) params.set("content", query.content);
  for (const id of query.channelIds ?? []) params.append("channel_id", id);
  for (const id of query.authorIds ?? []) params.append("author_id", id);
  for (const value of query.has ?? []) params.append("has", value);
  if (query.pinned !== undefined) params.set("pinned", String(query.pinned));
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.offset !== undefined) params.set("offset", String(query.offset));
  if (query.sortBy) params.set("sort_by", query.sortBy);
  if (query.after) params.set("min_id", dateToSnowflake(query.after));
  return params;
}

/** 搜索结果二维数组只取每组第一条；threads 用来补帖子标题。 */
export function parseSearchBody(body: RawSearchBody, guildId: Snowflake): DiscordSearchHit[] {
  const threadNames = new Map((body.threads ?? []).map((thread) => [thread.id, thread.name]));
  const hits: DiscordSearchHit[] = [];
  for (const group of body.messages ?? []) {
    const message = group[0];
    if (!message) continue;
    hits.push({
      messageId: message.id,
      channelId: message.channel_id,
      threadName: threadNames.get(message.channel_id),
      authorId: message.author.id,
      authorName: message.author.global_name ?? message.author.username,
      content: message.content,
      createdAt: new Date(message.timestamp),
      url: `https://discord.com/channels/${guildId}/${message.channel_id}/${message.id}`,
      isBot: message.author.bot ?? false,
      totalResults: body.total_results,
    });
  }
  return hits;
}

function isIndexNotReady(body: RawSearchBody): boolean {
  return typeof body.retry_after === "number" && !Array.isArray(body.messages);
}

async function searchWithRetry(
  client: Client,
  guildId: Snowflake,
  params: URLSearchParams,
): Promise<RawSearchBody> {
  const route = Routes.guildMessagesSearch(guildId);
  for (let attempt = 0; ; attempt += 1) {
    const body = (await client.rest.get(route, { query: params })) as RawSearchBody;
    if (!isIndexNotReady(body)) return body;
    if (attempt >= MAX_SEARCH_RETRIES) {
      throw new Error(`Discord 消息搜索索引未就绪：${body.message ?? "无说明"}`);
    }
    // retry_after 为 0 时文档要求也要等一小段时间，避免瞬间打满重试。
    await delay(Math.max((body.retry_after ?? 0) * 1000, 100));
  }
}

function isForumChannel(channel: { type: ChannelType } | null | undefined): channel is ForumChannel {
  return channel?.type === ChannelType.GuildForum;
}

async function fetchForumChannels(client: Client, guildId: Snowflake): Promise<Map<Snowflake, ForumChannel>> {
  const guild: Guild = await client.guilds.fetch(guildId);
  const channels = await guild.channels.fetch();
  const forums = new Map<Snowflake, ForumChannel>();
  for (const channel of channels.values()) {
    if (isForumChannel(channel)) forums.set(channel.id, channel);
  }
  return forums;
}

function toForumThreadInfo(thread: ThreadChannel, forum?: ForumChannel): ForumThreadInfo {
  const parentId = thread.parentId;
  if (!parentId) throw new Error(`帖子 ${thread.id} 没有父频道`);
  const tagNames = thread.appliedTags.map(
    (id) => forum?.availableTags.find((tag) => tag.id === id)?.name ?? id,
  );
  return {
    id: thread.id,
    parentId,
    guildId: thread.guildId,
    title: thread.name,
    tags: tagNames,
    ownerId: thread.ownerId,
    createdAt: thread.createdAt ?? new Date(0),
    archived: thread.archived ?? false,
    messageCount: thread.messageCount ?? 0,
  };
}

async function fetchChannelOrUndefined(client: Client, channelId: Snowflake) {
  try {
    return await client.channels.fetch(channelId);
  } catch (error) {
    if (isDiscordError(error, UNKNOWN_CHANNEL)) return null;
    throw error;
  }
}

export function createDiscordPort(client: Client): DiscordPort {
  return {
    async searchMessages(guildId, query) {
      const body = await searchWithRetry(client, guildId, buildSearchParams(query));
      return parseSearchBody(body, guildId);
    },

    async fetchMessages(channelId, opts): Promise<HistoryMessage[]> {
      const channel = await fetchChannelOrUndefined(client, channelId);
      if (!channel || !channel.isTextBased() || channel.isDMBased()) return [];
      const messages = await channel.messages.fetch({
        limit: opts.limit,
        before: opts.before,
        after: opts.after,
      });
      // API 按新→旧返回，历史统一时间正序。
      return [...messages.values()].reverse().map(toHistoryMessage);
    },

    async fetchThreadMessages(threadId, opts = {}): Promise<ThreadMessageHit[]> {
      const query = new URLSearchParams({ limit: String(opts.limit ?? 100) });
      if (opts.before) query.set("before", opts.before);
      let raw: RawChannelMessage[];
      try {
        raw = (await client.rest.get(Routes.channelMessages(threadId), {
          query,
        })) as RawChannelMessage[];
      } catch (error) {
        if (isDiscordError(error, UNKNOWN_CHANNEL) || isDiscordError(error, UNKNOWN_MESSAGE)) {
          return [];
        }
        throw error;
      }
      return raw.map((message) => ({
        messageId: message.id,
        authorId: message.author.id,
        authorName: message.author.global_name ?? message.author.username,
        isBot: Boolean(message.author.bot),
        content: message.content,
        createdAt: new Date(message.timestamp),
        pinned: Boolean(message.pinned),
        hasLink: (message.embeds?.length ?? 0) > 0 || /https?:\/\//i.test(message.content),
        hasAttachment: (message.attachments?.length ?? 0) > 0,
      }));
    },

    async fetchMember(guildId, userId): Promise<MemberInfo | undefined> {
      const guild = await client.guilds.fetch(guildId);
      try {
        const member = await guild.members.fetch(userId);
        return {
          id: member.id,
          displayName: member.displayName,
          username: member.user.username,
          avatarUrl: member.displayAvatarURL(),
          roleNames: member.roles.cache
            .filter((role) => role.id !== guild.id)
            .map((role) => role.name),
          joinedAt: member.joinedAt ?? undefined,
        };
      } catch (error) {
        if (isDiscordError(error, UNKNOWN_MEMBER)) return undefined;
        throw error;
      }
    },

    async sendDm(userId, payload): Promise<boolean> {
      const user = await client.users.fetch(userId);
      try {
        await user.send(payload as MessageCreateOptions);
        return true;
      } catch (error) {
        if (isDiscordError(error, CANNOT_DM_USER)) return false;
        throw error;
      }
    },

    async sendToChannel(channelId, payload): Promise<void> {
      const channel = await fetchChannelOrUndefined(client, channelId);
      if (!channel || !channel.isSendable()) {
        throw new Error(`频道 ${channelId} 不可发送消息`);
      }
      await channel.send(payload as MessageCreateOptions);
    },

    async listForumChannels(guildId): Promise<ForumChannelInfo[]> {
      const forums = await fetchForumChannels(client, guildId);
      return [...forums.values()].map((forum) => ({
        id: forum.id,
        guildId,
        name: forum.name,
        categoryId: forum.parentId ?? undefined,
        categoryName: forum.parent?.name,
        nsfw: forum.nsfw,
      }));
    },

    async listActiveThreads(guildId): Promise<ForumThreadInfo[]> {
      const forums = await fetchForumChannels(client, guildId);
      const guild = await client.guilds.fetch(guildId);
      const active = await guild.channels.fetchActiveThreads();
      const threads: ForumThreadInfo[] = [];
      for (const thread of active.threads.values()) {
        const forum = thread.parentId ? forums.get(thread.parentId) : undefined;
        if (!forum) continue;
        threads.push(toForumThreadInfo(thread, forum));
      }
      return threads;
    },

    async listArchivedThreads(forumId, before) {
      const channel = await fetchChannelOrUndefined(client, forumId);
      if (!isForumChannel(channel)) {
        throw new Error(`频道 ${forumId} 不是论坛频道`);
      }
      const fetched = await channel.threads.fetchArchived({ before, limit: 100 });
      const rawThreads = [...fetched.threads.values()];
      const archivedTimes = rawThreads
        .map((thread) => thread.archivedAt)
        .filter((date): date is Date => date instanceof Date);
      const nextBefore = archivedTimes.length > 0
        ? new Date(Math.min(...archivedTimes.map((date) => date.getTime())))
        : undefined;
      return {
        threads: rawThreads.map((thread) => toForumThreadInfo(thread, channel)),
        hasMore: fetched.hasMore,
        nextBefore,
      };
    },

    async fetchStarterContent(threadId): Promise<string | undefined> {
      const channel = await fetchChannelOrUndefined(client, threadId);
      if (!channel || !channel.isThread()) return undefined;
      try {
        const message = await channel.fetchStarterMessage();
        return message?.content;
      } catch (error) {
        if (
          isDiscordError(error, UNKNOWN_MESSAGE) ||
          isDiscordError(error, UNKNOWN_CHANNEL)
        ) {
          return undefined;
        }
        throw error;
      }
    },

    async fetchThread(threadId): Promise<ForumThreadInfo | undefined> {
      const channel = await fetchChannelOrUndefined(client, threadId);
      if (!channel || !channel.isThread() || !channel.parentId) return undefined;
      const parent = channel.parent;
      const forum = isForumChannel(parent)
        ? parent
        : (await fetchForumChannels(client, channel.guildId)).get(channel.parentId);
      if (!forum) return undefined;
      return toForumThreadInfo(channel, forum);
    },
  };
}
