import {
  Client,
  Events,
  GatewayIntentBits,
  Partials,
  type AnyThreadChannel,
  type Message,
  type PartialMessage,
} from "discord.js";
import { logger } from "@bg/core";
import type {
  AppConfig,
  ChatGateRepo,
  CooldownRepo,
  ReplyEngine,
  ReplyInput,
} from "@bg/core";
import { decide, type ChannelMutePort } from "./gate.ts";
import { HistoryCache, type HistoryFetcher } from "./history.ts";
import {
  buildThreadInfo,
  extractInbound,
  toChannelRef,
  toHistoryMessage,
} from "./inbound.ts";
import { Outbound, type OutboundOptions } from "./outbound.ts";
import { ChannelQueue } from "./queue.ts";
import {
  createInteractionDispatcher,
  prepareFeatures,
  registerCommands,
  runReadyHooks,
  type Feature,
} from "./features.ts";

/** 旧 MESSAGE_SETTINGS["DM_THRESHOLD"] */
export const DEFAULT_DM_THRESHOLD = 300;
/** 旧 get_reply_delay 的缺省值；接入配置后由调用方覆盖 */
export const DEFAULT_REPLY_DELAY_SECONDS = 30;

export interface BotDeps {
  config: AppConfig;
  gate: ChatGateRepo & ChannelMutePort;
  cooldowns: CooldownRepo;
  engine: ReplyEngine;
  features: Feature[];
  /** 每条服务器消息（含未被 @ 的）先过一遍内容过滤。 */
  onGuildMessage?(message: Message): Promise<void>;
  /** AI 回复发出后，用于检查输出内容。 */
  onReplySent?(message: Message, text: string): Promise<void>;
  /** 新帖子创建；暖贴等按帖子触发的功能接到这里。 */
  /** 只在真正新建的帖子上调用 */
  onThreadCreate?(thread: AnyThreadChannel): Promise<void>;
  /** 配置层正式接入前的覆盖入口 */
  outbound?: Partial<
    Pick<
      OutboundOptions,
      "dmThreshold" | "unrestrictedChannelIds" | "replyDelaySeconds"
    >
  >;
}

export interface Bot {
  client: Client;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export function createBot(deps: BotDeps): Bot {
  // 启动前就校验命令重名 / customId 前缀冲突。
  prepareFeatures(deps.features);

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.DirectMessages,
      GatewayIntentBits.GuildMessageReactions,
    ],
    partials: [Partials.Channel, Partials.Message, Partials.Reaction, Partials.GuildMember],
  });

  const outbound = new Outbound({
    dmThreshold: deps.outbound?.dmThreshold ?? DEFAULT_DM_THRESHOLD,
    unrestrictedChannelIds: deps.outbound?.unrestrictedChannelIds ?? [],
    replyDelaySeconds:
      deps.outbound?.replyDelaySeconds ?? DEFAULT_REPLY_DELAY_SECONDS,
  });
  const queue = new ChannelQueue(
    deps.config.BOT_MAX_CONCURRENT,
    deps.config.BOT_MAX_PER_CHANNEL,
  );

  const historyFetcher: HistoryFetcher = {
    async fetch(channelId, limit, beforeId) {
      const channel = await client.channels.fetch(channelId);
      if (!channel || !channel.isTextBased() || channel.isDMBased()) return [];
      const messages = await channel.messages.fetch({ limit, before: beforeId });
      // API 按新→旧返回，历史缓存统一时间正序。
      return [...messages.values()].reverse().map(toHistoryMessage);
    },
  };
  const history = new HistoryCache(historyFetcher, {
    limit: deps.config.CHANNEL_HISTORY_LIMIT,
    cutoffAt: deps.config.CHAT_HISTORY_CUTOFF,
  });

  const dispatchInteraction = createInteractionDispatcher(deps.features);

  client.on(Events.Error, (error) => {
    logger.error({ err: error }, "Discord 客户端错误");
  });
  client.on(Events.Warn, (message) => {
    logger.warn({ message }, "Discord 客户端警告");
  });

  client.on(Events.MessageCreate, (message) => {
    if (message.inGuild()) history.record(message.channelId, toHistoryMessage(message));
    enqueueMessage(message);
  });

  client.on(
    Events.MessageUpdate,
    (_oldMessage: Message | PartialMessage, newMessage: Message | PartialMessage) => {
      if (newMessage.inGuild() && newMessage.content !== null && !newMessage.partial) {
        history.record(newMessage.channelId, toHistoryMessage(newMessage));
      }
    },
  );

  client.on(Events.MessageDelete, (message) => {
    history.remove(message.channelId, message.id);
  });

  client.on(Events.GuildMemberUpdate, (before, after) => {
    for (const feature of deps.features) {
      void feature.onMemberUpdate?.(before, after).catch((error: unknown) => {
        logger.error({ err: error, feature: feature.name }, "功能 onMemberUpdate 失败");
      });
    }
  });

  client.on(Events.MessageReactionAdd, (reaction, user) => {
    if (user.bot) return;
    for (const feature of deps.features) {
      void feature.onReactionAdd?.(reaction, user).catch((error: unknown) => {
        logger.error({ err: error, feature: feature.name }, "功能 onReactionAdd 失败");
      });
    }
  });

  client.on(Events.ThreadCreate, (thread, newlyCreated) => {
    // bot 被拉进已有帖子也会触发 ThreadCreate；暖贴、发帖奖励只对真正的新帖。
    if (!deps.onThreadCreate || !newlyCreated) return;
    void deps.onThreadCreate(thread).catch((error: unknown) => {
      logger.error({ err: error, threadId: thread.id }, "处理新帖子失败");
    });
  });

  client.on(Events.InteractionCreate, (interaction) => {
    void dispatchInteraction(interaction).catch((error: unknown) => {
      logger.error({ err: error, interactionId: interaction.id }, "交互处理失败");
    });
  });

  /**
   * 同频道串一条 gate 链，保证异步查询不会把消息到达顺序打乱；
   * 真正的回复仍交给 ChannelQueue（全局并发上限只约束回复请求）。
   */
  const ingressChains = new Map<string, Promise<void>>();

  function enqueueMessage(message: Message): void {
    const channelId = message.channelId;
    const previous = ingressChains.get(channelId) ?? Promise.resolve();
    const task = previous.catch(() => undefined).then(() => handleMessage(message));
    const tail = task.then(
      () => undefined,
      () => undefined,
    );
    ingressChains.set(channelId, tail);
    void tail.then(() => {
      if (ingressChains.get(channelId) === tail) ingressChains.delete(channelId);
    });

    void task.catch(async (error: unknown) => {
      logger.error({ err: error, messageId: message.id }, "messageCreate 处理失败");
      try {
        await outbound.replyError(message);
      } catch (replyError) {
        logger.error(
          { err: replyError, messageId: message.id },
          "发送错误提示也失败了",
        );
      }
    });
  }

  async function handleMessage(message: Message): Promise<void> {
    if (message.inGuild() && deps.onGuildMessage) {
      try {
        await deps.onGuildMessage(message);
      } catch (error) {
        logger.error({ err: error, messageId: message.id }, "内容过滤失败");
      }
    }

    // 功能钩子先跑（发帖奖励等），再进门控；单个功能失败记录后继续。
    for (const feature of deps.features) {
      if (!feature.onMessage) continue;
      try {
        await feature.onMessage(message);
      } catch (error) {
        logger.error({ err: error, feature: feature.name }, "功能 onMessage 失败");
      }
    }

    const botUserId = client.user?.id;
    if (!botUserId) return;

    const channel = toChannelRef(message.channel);
    const threadOwnerId =
      message.channel.isThread() ? (message.channel.ownerId ?? undefined) : undefined;

    const decision = await decide(
      {
        guildId: message.guildId ?? undefined,
        authorId: message.author.id,
        authorIsBot: message.author.bot,
        isDM: !message.inGuild(),
        mentionedBot: message.mentions.users.has(botUserId),
        channel,
        threadOwnerId,
      },
      {
        gate: deps.gate,
        cooldowns: deps.cooldowns,
        guildAllowlist: deps.config.GUILD_ALLOWLIST,
        mutes: deps.gate,
      },
      new Date(),
    );

    if (!decision.respond) {
      logger.debug(
        { messageId: message.id, authorId: message.author.id, reason: decision.reason },
        "消息未通过门控",
      );
      return;
    }

    // 不 await：入队顺序已由 ingress 链保证；等待回复会让同频道后续消息的功能钩子（发帖奖励等）被 LLM 耗时拖住。
    // respond 自己处理全部错误。
    const enqueuedAt = Date.now();
    void queue.run(message.channelId, () => respond(message, botUserId, channel, enqueuedAt));
  }

  async function respond(
    message: Message,
    botUserId: string,
    channel: ReplyInput["channel"],
    enqueuedAt: number,
  ): Promise<void> {
    const startedAt = Date.now();
    try {
      const thread = message.channel.isThread()
        ? await buildThreadInfo(message.channel, message.guild!, botUserId)
        : undefined;

      const inbound = await extractInbound(message, botUserId);
      const historyMessages = await history.get(message.channelId, message.id);

      const input: ReplyInput = {
        guildId: message.guildId ?? undefined,
        guildName: message.guild?.name ?? "私信",
        channel,
        thread,
        author: {
          id: message.author.id,
          displayName: message.author.displayName,
        },
        content: inbound.content,
        repliedContent: inbound.repliedContent,
        images: inbound.images,
        history: historyMessages,
        botUserId,
        now: new Date(),
      };

      const engineStartedAt = Date.now();
      const output = await outbound.withTyping(message.channel, async () => {
        const out = await deps.engine.reply(input);
        if (out.text.trim()) await outbound.replyDelay();
        return out;
      });
      const generatedAt = Date.now();
      await outbound.send(message, output.text);
      const finishedAt = Date.now();
      logger.info(
        {
          messageId: message.id,
          channelId: message.channelId,
          queueMs: startedAt - enqueuedAt,
          workMs: finishedAt - startedAt,
          totalMs: finishedAt - enqueuedAt,
          prepMs: output.prepMs,
          engineMs: generatedAt - engineStartedAt,
          sendMs: finishedAt - generatedAt,
          modelRounds: output.modelRounds,
          promptTokens: output.promptTokens,
          tools: output.toolsCalled,
          toolMs: output.toolMs,
          slowTools: output.slowTools,
          assembleMs: output.assembleMs,
          promptMs: output.promptMs,
          formatMs: output.formatMs,
          roundTrace: output.roundTrace,
          payload: output.requestPayload,
          retriedForGarbled: output.retriedForGarbled,
          queued: queue.pendingChannels,
          active: queue.activeCount,
          channelActive: queue.activeIn(message.channelId),
        },
        "回复耗时",
      );
      if (deps.onReplySent) {
        try {
          await deps.onReplySent(message, output.text);
        } catch (error) {
          logger.error({ err: error, messageId: message.id }, "AI 输出过滤失败");
        }
      }
    } catch (error) {
      logger.error({ err: error, messageId: message.id }, "生成或发送回复失败");
      try {
        await outbound.replyError(message);
      } catch (replyError) {
        logger.error(
          { err: replyError, messageId: message.id },
          "发送错误提示也失败了",
        );
      }
    }
  }

  let startPromise: Promise<void> | undefined;

  async function start(): Promise<void> {
    if (startPromise) return startPromise;

    startPromise = (async () => {
      const ready = Promise.withResolvers<void>();
      const onReady = (): void => ready.resolve();
      const onError = (error: Error): void => ready.reject(error);
      client.once(Events.ClientReady, onReady);
      client.once(Events.Error, onError);

      try {
        await client.login(deps.config.DISCORD_TOKEN);
        await ready.promise;
      } finally {
        client.off(Events.ClientReady, onReady);
        client.off(Events.Error, onError);
      }

      await registerCommands(client, deps.features, deps.config.GUILD_ALLOWLIST);
      await runReadyHooks(deps.features, client);
    })();

    return startPromise;
  }

  async function stop(): Promise<void> {
    await client.destroy();
  }

  return { client, start, stop };
}
