import type {
  channelSettings,
  configOverrides,
  conversationBlocks,
  cooldownEvents,
  cooldownState,
  globalSettings,
  guildSettings,
  mutedChannels,
  tutorialThreadSettings,
  warmupChannels,
  yearlySummaryLog,
} from "@bg/db";
import type { Row } from "../types.ts";
import {
  asBool,
  asNumber,
  embeddingString,
  parseJson,
  parseTimestamp,
  requireString,
  asString,
} from "./values.ts";

/** 新架构由 env 决定模型/身份；只保留仍在运行时读取的全局键。 */
export const KEPT_GLOBAL_KEYS: Record<string, true> = {
  chat_enabled: true,
  feeding_command_enabled: true,
  guidance_message_id: true,
  guidance_url: true,
  disabled_tools: true,
  protected_tools: true,
  reply_delay_seconds: true,
};

export function mapGuildSettings(row: Row): typeof guildSettings.$inferInsert {
  return {
    guildId: requireString(row["guild_id"], "guild_id"),
    chatEnabled: asBool(row["chat_enabled"], true),
    warmupEnabled: asBool(row["warm_up_enabled"], true),
  };
}

export function mapChannelSetting(
  row: Row,
): typeof channelSettings.$inferInsert {
  return {
    guildId: requireString(row["guild_id"], "guild_id"),
    entityId: requireString(row["entity_id"], "entity_id"),
    entityType: requireString(row["entity_type"], "entity_type"),
    chatEnabled:
      row["is_chat_enabled"] === null || row["is_chat_enabled"] === undefined
        ? null
        : asBool(row["is_chat_enabled"]),
    cooldownSeconds:
      row["cooldown_seconds"] === null || row["cooldown_seconds"] === undefined
        ? null
        : asNumber(row["cooldown_seconds"]),
    cooldownDuration:
      row["cooldown_duration"] === null || row["cooldown_duration"] === undefined
        ? null
        : asNumber(row["cooldown_duration"]),
    cooldownLimit:
      row["cooldown_limit"] === null || row["cooldown_limit"] === undefined
        ? null
        : asNumber(row["cooldown_limit"]),
  };
}

export function mapWarmupChannel(row: Row): typeof warmupChannels.$inferInsert {
  return {
    guildId: requireString(row["guild_id"], "guild_id"),
    channelId: requireString(row["channel_id"], "channel_id"),
  };
}

export function mapMutedChannel(row: Row): typeof mutedChannels.$inferInsert {
  return {
    channelId: requireString(row["channel_id"], "channel_id"),
    mutedAt: parseTimestamp(row["muted_at"]) ?? new Date(0),
    mutedUntil: parseTimestamp(row["muted_until"]),
  };
}

export function mapCooldownState(row: Row): typeof cooldownState.$inferInsert {
  return {
    userId: requireString(row["user_id"], "user_id"),
    channelId: requireString(row["channel_id"], "channel_id"),
    lastMessageAt:
      parseTimestamp(row["last_message_timestamp"]) ?? new Date(0),
  };
}

export function mapCooldownEvent(row: Row): typeof cooldownEvents.$inferInsert {
  return {
    id: asNumber(row["id"]),
    userId: requireString(row["user_id"], "user_id"),
    channelId: requireString(row["channel_id"], "channel_id"),
    occurredAt: parseTimestamp(row["timestamp"]) ?? new Date(0),
  };
}

export function mapConversationBlock(
  row: Row,
): typeof conversationBlocks.$inferInsert {
  return {
    id: asNumber(row["id"]),
    discordId: requireString(row["discord_id"], "discord_id"),
    conversationText: requireString(row["conversation_text"], "conversation_text"),
    startTime: parseTimestamp(row["start_time"]) ?? new Date(0),
    endTime: parseTimestamp(row["end_time"]) ?? new Date(0),
    messageCount: asNumber(row["message_count"]),
    embedding: embeddingString(row["qwen_embedding"]),
    summarized: asBool(row["summarized"]),
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
    updatedAt: parseTimestamp(row["updated_at"]) ?? undefined,
  };
}

export function mapGlobalSetting(
  row: Row,
  now: Date,
): typeof globalSettings.$inferInsert | null {
  const key = requireString(row["key"], "key");
  if (KEPT_GLOBAL_KEYS[key] !== true) return null;
  return { key, value: requireString(row["value"], "value"), updatedAt: now };
}

export function mapConfigOverride(
  row: Row,
): typeof configOverrides.$inferInsert {
  return {
    key: requireString(row["key"], "key"),
    value: parseJson(row["value"]),
    updatedAt: parseTimestamp(row["updated_at"]) ?? undefined,
  };
}

export function mapYearlySummaryLog(
  row: Row,
): typeof yearlySummaryLog.$inferInsert {
  return {
    userId: requireString(row["user_id"], "user_id"),
    year: asNumber(row["year"]),
    sentAt: parseTimestamp(row["sent_at"]) ?? undefined,
  };
}

export function mapTutorialThreadSetting(
  row: Row,
): typeof tutorialThreadSettings.$inferInsert {
  return {
    threadId: requireString(row["thread_id"], "thread_id"),
    searchMode: asString(row["search_mode"]) ?? "ISOLATED",
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
    updatedAt: parseTimestamp(row["updated_at"]) ?? undefined,
  };
}
