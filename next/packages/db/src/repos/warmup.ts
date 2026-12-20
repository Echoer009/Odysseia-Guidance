import { and, eq } from "drizzle-orm";
import type { Snowflake } from "@bg/core";
import type { Db } from "../client.ts";
import {
  configOverrides,
  guildSettings,
  threadSettings,
  warmupChannels,
} from "../schema/index.ts";

export interface ThreadWarmupSettings {
  /** null = 用户还没做过选择，需要私信征求同意 */
  warmupEnabled: boolean | null;
  blocksThreadReplies: boolean;
}

export interface WarmupMessages {
  consent_prompts: string[];
  consent_dm: string;
  consent_accept_label: string;
  consent_decline_label: string;
  consent_accept_response: string;
  consent_decline_response: string;
  consent_error_response: string;
}

export interface WarmupRepo {
  isWarmupEnabled(guildId: Snowflake): Promise<boolean>;
  isWarmupChannel(guildId: Snowflake, channelId: Snowflake): Promise<boolean>;
  getThreadSettings(userId: Snowflake): Promise<ThreadWarmupSettings>;
  setWarmupEnabled(userId: Snowflake, enabled: boolean): Promise<void>;
  getMessagesOverride(): Promise<Partial<WarmupMessages> | undefined>;
}

export function createWarmupRepo(db: Db): WarmupRepo {
  return {
    /** 旧 chat_settings_service.is_warm_up_enabled：没有配置行时默认开启。 */
    async isWarmupEnabled(guildId: Snowflake): Promise<boolean> {
      const rows = await db
        .select({ enabled: guildSettings.warmupEnabled })
        .from(guildSettings)
        .where(eq(guildSettings.guildId, guildId))
        .limit(1);
      return rows[0]?.enabled ?? true;
    },

    async isWarmupChannel(
      guildId: Snowflake,
      channelId: Snowflake,
    ): Promise<boolean> {
      const rows = await db
        .select({ channelId: warmupChannels.channelId })
        .from(warmupChannels)
        .where(
          and(
            eq(warmupChannels.guildId, guildId),
            eq(warmupChannels.channelId, channelId),
          ),
        )
        .limit(1);
      return rows.length > 0;
    },

    async getThreadSettings(userId: Snowflake): Promise<ThreadWarmupSettings> {
      const rows = await db
        .select({
          warmupEnabled: threadSettings.warmupEnabled,
          blocksThreadReplies: threadSettings.blocksThreadReplies,
        })
        .from(threadSettings)
        .where(eq(threadSettings.userId, userId))
        .limit(1);
      return (
        rows[0] ?? { warmupEnabled: null, blocksThreadReplies: false }
      );
    },

    async setWarmupEnabled(userId: Snowflake, enabled: boolean): Promise<void> {
      await db
        .insert(threadSettings)
        .values({ userId, warmupEnabled: enabled })
        .onConflictDoUpdate({
          target: threadSettings.userId,
          set: { warmupEnabled: enabled, updatedAt: new Date() },
        });
    },

    /** 旧 feature.warmup_messages 覆盖；未配置时返回 undefined 由调用方用内置文案。 */
    async getMessagesOverride(): Promise<Partial<WarmupMessages> | undefined> {
      const rows = await db
        .select({ value: configOverrides.value })
        .from(configOverrides)
        .where(eq(configOverrides.key, "feature.warmup_messages"))
        .limit(1);
      return rows[0]?.value as Partial<WarmupMessages> | undefined;
    },
  };
}

