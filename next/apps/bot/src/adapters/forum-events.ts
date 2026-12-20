import { ChannelType, Events, type AnyThreadChannel, type Client, type Message, type PartialMessage } from "discord.js";
import { logger } from "@bg/core";
import type { ForumIndexer, ForumMessageEvent } from "@bg/indexer";

const LINK_PATTERN = /https?:\/\/\S+/;

function forumThreadOf(message: Message | PartialMessage): AnyThreadChannel | undefined {
  const channel = message.channel;
  if (!channel.isThread() || channel.parent?.type !== ChannelType.GuildForum) return undefined;
  return channel;
}

function toForumEvent(message: Message<true>, thread: AnyThreadChannel): ForumMessageEvent {
  return {
    messageId: message.id,
    guildId: message.guildId,
    threadId: thread.id,
    forumId: thread.parentId!,
    threadTitle: thread.name,
    threadOwnerId: thread.ownerId,
    authorId: message.author.id,
    authorName: message.member?.displayName ?? message.author.displayName,
    content: message.content,
    createdAt: message.createdAt,
    isBot: message.author.bot,
    pinned: message.pinned,
    hasLink: LINK_PATTERN.test(message.content),
    hasAttachment: message.attachments.size > 0,
  };
}

/** 把论坛相关的网关事件转给索引器；索引失败只记日志，不影响聊天主链路。 */
export function attachForumIndexer(client: Client, indexer: ForumIndexer, guildIds: readonly string[]): void {
  const guilds = new Set(guildIds);
  const run = (label: string, task: Promise<void>) => {
    task.catch((error: unknown) => logger.warn({ err: error }, `论坛索引${label}失败`));
  };
  const inScope = (guildId: string | null) => guildId !== null && guilds.has(guildId);

  client.on(Events.MessageCreate, (message) => {
    if (!message.inGuild() || !inScope(message.guildId)) return;
    const thread = forumThreadOf(message);
    if (thread) run("新消息", indexer.onMessage(toForumEvent(message, thread)));
  });

  client.on(Events.MessageUpdate, (_old, updated) => {
    if (!inScope(updated.guildId)) return;
    const thread = forumThreadOf(updated);
    if (!thread) return;
    run(
      "消息编辑",
      (updated.partial ? updated.fetch() : Promise.resolve(updated)).then((message) => {
        if (message.inGuild()) return indexer.onMessageUpdate(toForumEvent(message, thread));
      }),
    );
  });

  client.on(Events.MessageDelete, (message) => {
    if (!inScope(message.guildId)) return;
    const thread = forumThreadOf(message);
    if (thread) run("消息删除", indexer.onMessageDelete({ threadId: thread.id, messageId: message.id }));
  });

  client.on(Events.ThreadCreate, (thread) => {
    if (!inScope(thread.guildId) || thread.parent?.type !== ChannelType.GuildForum) return;
    run("新帖", indexer.onThreadCreate({ id: thread.id }));
  });

  client.on(Events.ThreadDelete, (thread) => {
    if (!inScope(thread.guildId)) return;
    run("删帖", indexer.onThreadDelete(thread.id));
  });
}
