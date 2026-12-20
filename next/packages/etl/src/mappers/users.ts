import type {
  activityIntents,
  affection,
  blacklists,
  commandSettings,
  memoryNotes,
  personaPreferences,
  threadSettings,
  toolSettings,
  warnings,
} from "@bg/db";
import type { Row } from "../types.ts";
import {
  asBool,
  asNumber,
  parseDateOnly,
  parseTimestamp,
  requireString,
  stringList,
  pick,
} from "./values.ts";

export function mapAffection(row: Row): typeof affection.$inferInsert {
  return {
    userId: requireString(row["user_id"], "user_id"),
    points: asNumber(row["affection_points"]),
    dailyGain: asNumber(row["daily_affection_gain"]),
    lastUpdateDate: parseDateOnly(row["last_update_date"]),
    lastInteractionDate: parseDateOnly(row["last_interaction_date"]),
    lastGiftDate: parseDateOnly(row["last_gift_date"]),
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
    updatedAt: parseTimestamp(row["updated_at"]) ?? undefined,
  };
}

export function mapMemoryNote(row: Row): typeof memoryNotes.$inferInsert {
  return {
    id: asNumber(row["id"]),
    userId: requireString(row["user_id"], "user_id"),
    category: requireString(row["category"], "category"),
    content: requireString(row["content"], "content"),
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
    updatedAt: parseTimestamp(row["updated_at"]) ?? undefined,
  };
}

export function mapPersona(row: Row): typeof personaPreferences.$inferInsert {
  return {
    userId: requireString(row["user_id"], "user_id"),
    style: (row["persona_style"] as string | null) ?? "default",
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
    updatedAt: parseTimestamp(row["updated_at"]) ?? undefined,
  };
}

export function mapToolSettings(row: Row): typeof toolSettings.$inferInsert {
  return {
    userId: requireString(row["user_id"], "user_id"),
    enabledTools: stringList(row["enabled_tools"], "enabled_tools"),
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
    updatedAt: parseTimestamp(row["updated_at"]) ?? undefined,
  };
}

export function mapCommandSettings(row: Row): typeof commandSettings.$inferInsert {
  return {
    userId: requireString(row["user_id"], "user_id"),
    enabledCommands: stringList(row["enabled_commands"], "enabled_commands"),
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
    updatedAt: parseTimestamp(row["updated_at"]) ?? undefined,
  };
}

export function hasThreadSettings(row: Row): boolean {
  return (
    asBool(row["blocks_thread_replies"]) ||
    row["thread_cooldown_seconds"] !== null ||
    row["thread_cooldown_duration"] !== null ||
    row["thread_cooldown_limit"] !== null ||
    row["has_withered_sunflower"] !== null
  );
}

/** 旧 economy.user_coins 同时承载钱和帖子偏好，这里只取偏好字段。 */
export function mapThreadSettings(row: Row): typeof threadSettings.$inferInsert {
  const sunflower = row["has_withered_sunflower"];
  return {
    userId: requireString(row["user_id"], "user_id"),
    blocksThreadReplies: asBool(row["blocks_thread_replies"]),
    cooldownSeconds: row["thread_cooldown_seconds"] === null ? null : asNumber(row["thread_cooldown_seconds"]),
    cooldownDuration: row["thread_cooldown_duration"] === null ? null : asNumber(row["thread_cooldown_duration"]),
    cooldownLimit: row["thread_cooldown_limit"] === null ? null : asNumber(row["thread_cooldown_limit"]),
    warmupEnabled:
      sunflower === null || sunflower === undefined ? null : asNumber(sunflower) === 0,
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
    updatedAt: parseTimestamp(row["updated_at"]) ?? undefined,
  };
}

export function mapWarning(row: Row): typeof warnings.$inferInsert {
  return {
    id: asNumber(row["id"]),
    userId: requireString(row["user_id"], "user_id"),
    guildId: requireString(row["guild_id"], "guild_id"),
    count: asNumber(row["warning_count"]),
    updatedAt: parseTimestamp(row["updated_at"]) ?? undefined,
  };
}

export function mapGuildBlacklist(
  row: Row,
  now: Date,
): typeof blacklists.$inferInsert {
  return {
    userId: requireString(row["user_id"], "user_id"),
    guildId: requireString(row["guild_id"], "guild_id"),
    expiresAt: parseTimestamp(row["expires_at"]) ?? now,
    createdAt: now,
  };
}

export function mapGlobalBlacklist(
  row: Row,
  now: Date,
): typeof blacklists.$inferInsert {
  return {
    userId: requireString(row["user_id"], "user_id"),
    guildId: null,
    expiresAt: parseTimestamp(row["expires_at"]) ?? now,
    createdAt: now,
  };
}

/** global_settings 里的 user_intent:<id> 拆成 per-user 小应用偏好。 */
export function parseActivityIntent(row: Row): typeof activityIntents.$inferInsert | null {
  const key = String(row["key"]);
  if (!key.startsWith("user_intent:")) return null;
  const userId = key.slice("user_intent:".length);
  if (!userId) return null;
  const intent = String(pick(row, "value") ?? "");
  if (!intent) return null;
  return { userId, intent };
}
