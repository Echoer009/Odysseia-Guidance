import { logger, type DiscordPort, type DiscordSearchHit, type ReplyInput } from "@bg/core";
import { formatBeijing, truncate, type SearchOutcome } from "./shared.ts";

async function search(
  discord: DiscordPort,
  guildId: string,
  query: string,
  channelIds?: string[],
): Promise<DiscordSearchHit[]> {
  return discord.searchMessages(guildId, {
    content: query,
    ...(channelIds ? { channelIds } : {}),
    sortBy: "relevance",
    limit: 25,
  });
}

function formatChannelResults(hits: DiscordSearchHit[]): string {
  if (hits.length === 0) {
    return "没有找到相关消息。不要编造聊天记录，可以换个关键词再搜。";
  }
  const lines = [`找到 ${hits.length} 条相关消息（当前频道优先）：`];
  hits.forEach((hit, index) => {
    lines.push(
      `${index + 1}. ${hit.authorName}（${formatBeijing(hit.createdAt)}）\n` +
        `   ${truncate(hit.content.replace(/\s+/g, " ").trim(), 300)}\n` +
        `   链接: ${hit.url}`,
    );
  });
  return lines.join("\n");
}

/**
 * 先用官方搜索限定当前频道/帖子，再搜全服；当前频道结果在前，按消息 id 去重。
 * 一半失败时仍返回另一半，只有两路都失败才抛错。
 */
export async function searchChannel(
  discord: DiscordPort,
  input: ReplyInput,
  query: string,
  limit: number,
): Promise<SearchOutcome> {
  const guildId = input.guildId;
  if (!guildId) throw new Error("频道消息搜索只能在服务器中使用");

  const [current, guild] = await Promise.all([
    search(discord, guildId, query, [input.channel.id]).catch((error: unknown) => {
      logger.warn({ err: error }, "当前频道消息搜索失败");
      return undefined;
    }),
    search(discord, guildId, query).catch((error: unknown) => {
      logger.warn({ err: error }, "全服消息搜索失败");
      return undefined;
    }),
  ]);

  if (!current && !guild) throw new Error("Discord 消息搜索失败，请稍后再试");

  const seen = new Set<string>();
  const combined: DiscordSearchHit[] = [];
  for (const hit of [...(current ?? []), ...(guild ?? [])]) {
    if (seen.has(hit.messageId)) continue;
    seen.add(hit.messageId);
    combined.push(hit);
  }

  const results = combined.slice(0, limit);
  return { text: formatChannelResults(results), results };
}
