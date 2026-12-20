import type {
  ChannelRef,
  ChatGateRepo,
  CooldownPolicy,
  CooldownRepo,
  Snowflake,
} from "@bg/core";

/**
 * 一条消息的全部门控事实。这里只放纯数据，discord.js 对象在 bot.ts 里转换。
 */
export interface GateFacts {
  guildId?: Snowflake;
  authorId: Snowflake;
  authorIsBot: boolean;
  isDM: boolean;
  mentionedBot: boolean;
  channel: ChannelRef;
  /** 帖主；非帖子为 undefined */
  threadOwnerId?: Snowflake;
}

export interface ChannelMutePort {
  isChannelMuted(channelId: Snowflake, now: Date): Promise<boolean>;
}

/**
 * 门控需要的窄接口。guildAllowlist 来自配置，放在这里避免 decide 依赖 AppConfig。
 */
export interface GatePorts {
  gate: ChatGateRepo;
  cooldowns: CooldownRepo;
  guildAllowlist: readonly Snowflake[];
  /** 旧 message_processor 的频道禁言检查；帖子不受影响。 */
  mutes?: ChannelMutePort;
}

export type GateDecision =
  | { respond: true; cooldown: CooldownPolicy }
  | { respond: false; reason: string };

/**
 * 按旧系统 ai_chat_cog.on_message → chat_service.should_process_message 的顺序判定。
 * 注意冷却先由 tryAcquire 原子记录，之后才查服务器黑名单：旧系统即使在黑名单里
 * 也已经写入了这次冷却时间戳，行为要一致。
 */
export async function decide(
  facts: GateFacts,
  ports: GatePorts,
  now: Date,
): Promise<GateDecision> {
  if (facts.authorIsBot) return { respond: false, reason: "bot_author" };
  if (facts.isDM) return { respond: false, reason: "dm" };
  if (!facts.mentionedBot) return { respond: false, reason: "not_mentioned" };
  if (ports.guildAllowlist.length > 0 && !ports.guildAllowlist.includes(facts.guildId ?? "")) {
    return { respond: false, reason: "guild_not_allowed" };
  }
  if (!facts.guildId) return { respond: false, reason: "no_guild" };

  // 旧 message_processor 只按消息所在频道 id 查禁言；帖子的 id 与父频道不同，因此天然豁免。
  if (
    facts.channel.kind !== "thread" &&
    ports.mutes &&
    (await ports.mutes.isChannelMuted(facts.channel.id, now))
  ) {
    return { respond: false, reason: "channel_muted" };
  }

  // 帖子创建者选择不让小类回复，优先于黑名单/聊天开关。
  if (facts.threadOwnerId !== undefined) {
    if (await ports.gate.ownerBlocksThreadReplies(facts.threadOwnerId)) {
      return { respond: false, reason: "thread_owner_blocked" };
    }
  }

  if (await ports.gate.isGloballyBlacklisted(facts.authorId, now)) {
    return { respond: false, reason: "globally_blacklisted" };
  }

  if (!(await ports.gate.isChatGloballyEnabled(facts.guildId))) {
    return { respond: false, reason: "guild_chat_disabled" };
  }

  // 旧 get_effective_channel_config 在计算频道配置时一并读取帖主个人冷却。
  const threadOwnerCooldown =
    facts.threadOwnerId === undefined
      ? undefined
      : await ports.gate.getThreadOwnerCooldown(facts.threadOwnerId);

  const channelConfig = await ports.gate.getEffectiveChannelConfig(
    facts.guildId,
    facts.channel,
  );
  if (!channelConfig.chatEnabled && threadOwnerCooldown === undefined) {
    return { respond: false, reason: "channel_disabled" };
  }

  // 帖主个人冷却优先于频道/分类冷却（旧系统在 get_effective_channel_config 里做同样的覆盖）。
  const cooldown = threadOwnerCooldown ?? channelConfig.cooldown;
  if (!(await ports.cooldowns.tryAcquire(facts.authorId, facts.channel.id, cooldown, now))) {
    return { respond: false, reason: "cooldown" };
  }

  // 顺序照搬旧系统：冷却已记录后再查服务器黑名单。
  if (await ports.gate.isBlacklisted(facts.authorId, facts.guildId, now)) {
    return { respond: false, reason: "guild_blacklisted" };
  }

  return { respond: true, cooldown };
}
