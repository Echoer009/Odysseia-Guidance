import { and, eq, gt, inArray, isNull } from "drizzle-orm";
import type {
  ChatGateRepo,
  CooldownPolicy,
  EffectiveChannelConfig,
  Snowflake,
  ChannelRef,
} from "@bg/core";
import type { Db } from "../client.ts";
import {
  blacklists,
  channelSettings,
  globalSettings,
  guildSettings,
  mutedChannels,
  threadSettings,
} from "../schema/index.ts";

export interface ChannelMuteRepo {
  /** muted_until 过期即视为未禁言。 */
  isChannelMuted(channelId: Snowflake, now: Date): Promise<boolean>;
  muteChannel(channelId: Snowflake, minutes: number, now: Date): Promise<void>;
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return value.toLowerCase() === "true" || value === "1";
}

function cooldownFromRow(row: {
  cooldownSeconds: number | null;
  cooldownDuration: number | null;
  cooldownLimit: number | null;
}): CooldownPolicy {
  const policy: CooldownPolicy = {};
  if (row.cooldownSeconds !== null) policy.seconds = row.cooldownSeconds;
  if (row.cooldownDuration !== null) policy.durationSeconds = row.cooldownDuration;
  if (row.cooldownLimit !== null) policy.limit = row.cooldownLimit;
  return policy;
}

export function createChatGateRepo(db: Db): ChatGateRepo & ChannelMuteRepo {
  return {
    async isChatGloballyEnabled(guildId: Snowflake): Promise<boolean> {
      const guild = await db
        .select({ chatEnabled: guildSettings.chatEnabled })
        .from(guildSettings)
        .where(eq(guildSettings.guildId, guildId))
        .limit(1);
      if (guild[0]) return guild[0].chatEnabled;

      const global = await db
        .select({ value: globalSettings.value })
        .from(globalSettings)
        .where(eq(globalSettings.key, "chat_enabled"))
        .limit(1);
      return parseBool(global[0]?.value, true);
    },

    async getEffectiveChannelConfig(
      guildId: Snowflake,
      channel: ChannelRef,
    ): Promise<EffectiveChannelConfig> {
      // 帖子继承父频道的配置，分类则取帖子所在分类。
      const channelId =
        channel.kind === "thread" ? (channel.parentId ?? channel.id) : channel.id;
      const ids = [channel.categoryId, channelId].filter(
        (id): id is string => id !== undefined,
      );

      const rows = ids.length
        ? await db
            .select({
              entityId: channelSettings.entityId,
              chatEnabled: channelSettings.chatEnabled,
              cooldownSeconds: channelSettings.cooldownSeconds,
              cooldownDuration: channelSettings.cooldownDuration,
              cooldownLimit: channelSettings.cooldownLimit,
            })
            .from(channelSettings)
            .where(
              and(
                eq(channelSettings.guildId, guildId),
                inArray(channelSettings.entityId, ids),
              ),
            )
        : [];
      const byId = new Map(rows.map((row) => [row.entityId, row]));

      const config: EffectiveChannelConfig = {
        chatEnabled: true,
        cooldown: {},
      };

      // 旧实现按字段逐个覆盖（null 才表示继承）；分类先，频道后。
      for (const id of ids) {
        const row = byId.get(id);
        if (!row) continue;
        if (row.chatEnabled !== null) config.chatEnabled = row.chatEnabled;
        const policy = cooldownFromRow(row);
        if (policy.seconds !== undefined) config.cooldown.seconds = policy.seconds;
        if (policy.durationSeconds !== undefined)
          config.cooldown.durationSeconds = policy.durationSeconds;
        if (policy.limit !== undefined) config.cooldown.limit = policy.limit;
      }

      return config;
    },

    async getThreadOwnerCooldown(
      ownerId: Snowflake,
    ): Promise<CooldownPolicy | undefined> {
      const rows = await db
        .select({
          cooldownSeconds: threadSettings.cooldownSeconds,
          cooldownDuration: threadSettings.cooldownDuration,
          cooldownLimit: threadSettings.cooldownLimit,
        })
        .from(threadSettings)
        .where(eq(threadSettings.userId, ownerId))
        .limit(1);
      const row = rows[0];
      if (!row) return undefined;

      // 旧 coin_service：固定秒数优先；否则时间窗次数；两者都没有 = 未设置。
      if (row.cooldownSeconds !== null) return { seconds: row.cooldownSeconds };
      if (row.cooldownDuration !== null && row.cooldownLimit !== null) {
        return {
          durationSeconds: row.cooldownDuration,
          limit: row.cooldownLimit,
        };
      }
      return undefined;
    },

    async ownerBlocksThreadReplies(ownerId: Snowflake): Promise<boolean> {
      const rows = await db
        .select({ blocks: threadSettings.blocksThreadReplies })
        .from(threadSettings)
        .where(eq(threadSettings.userId, ownerId))
        .limit(1);
      return rows[0]?.blocks ?? false;
    },

    async isGloballyBlacklisted(userId: Snowflake, now: Date): Promise<boolean> {
      const rows = await db
        .select({ id: blacklists.id })
        .from(blacklists)
        .where(
          and(
            eq(blacklists.userId, userId),
            isNull(blacklists.guildId),
            gt(blacklists.expiresAt, now),
          ),
        )
        .limit(1);
      return rows.length > 0;
    },

    async isBlacklisted(
      userId: Snowflake,
      guildId: Snowflake,
      now: Date,
    ): Promise<boolean> {
      const rows = await db
        .select({ id: blacklists.id })
        .from(blacklists)
        .where(
          and(
            eq(blacklists.userId, userId),
            eq(blacklists.guildId, guildId),
            gt(blacklists.expiresAt, now),
          ),
        )
        .limit(1);
      return rows.length > 0;
    },

    async isChannelMuted(channelId: Snowflake, now: Date): Promise<boolean> {
      const rows = await db
        .select({ mutedUntil: mutedChannels.mutedUntil })
        .from(mutedChannels)
        .where(eq(mutedChannels.channelId, channelId))
        .limit(1);
      const mutedUntil = rows[0]?.mutedUntil;
      if (!mutedUntil) return false;
      if (mutedUntil.getTime() > now.getTime()) return true;
      await db
        .delete(mutedChannels)
        .where(eq(mutedChannels.channelId, channelId));
      return false;
    },

    async muteChannel(
      channelId: Snowflake,
      minutes: number,
      now: Date,
    ): Promise<void> {
      const mutedUntil = new Date(now.getTime() + minutes * 60_000);
      await db
        .insert(mutedChannels)
        .values({ channelId, mutedAt: now, mutedUntil })
        .onConflictDoUpdate({
          target: mutedChannels.channelId,
          set: { mutedAt: now, mutedUntil },
        });
    },
  };
}

