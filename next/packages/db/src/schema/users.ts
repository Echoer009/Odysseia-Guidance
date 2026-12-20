import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const usersSchema = pgSchema("users");

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

// 旧 user.user_affection；等级名/阈值由代码里的配置决定，库只存点数。
export const affection = usersSchema.table(
  "affection",
  {
    userId: text("user_id").primaryKey(),
    points: integer("points").notNull().default(0),
    dailyGain: integer("daily_gain").notNull().default(0),
    lastUpdateDate: date("last_update_date"),
    lastInteractionDate: date("last_interaction_date"),
    lastGiftDate: date("last_gift_date"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("affection_points_idx").on(t.points)],
);

export const memoryNotes = usersSchema.table(
  "memory_notes",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    category: text("category").notNull(),
    content: text("content").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("memory_notes_user_category_idx").on(t.userId, t.category, t.createdAt),
  ],
);

export const personaPreferences = usersSchema.table("persona_preferences", {
  userId: text("user_id").primaryKey(),
  style: text("style").notNull().default("default"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const toolSettings = usersSchema.table("tool_settings", {
  userId: text("user_id").primaryKey(),
  enabledTools: jsonb("enabled_tools").$type<string[]>().notNull().default([]),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const commandSettings = usersSchema.table("command_settings", {
  userId: text("user_id").primaryKey(),
  enabledCommands: jsonb("enabled_commands").$type<string[]>().notNull().default([]),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// 旧 economy.user_coins 里与钱无关、属于用户对帖子的偏好，归到用户域。
export const threadSettings = usersSchema.table("thread_settings", {
  userId: text("user_id").primaryKey(),
  blocksThreadReplies: boolean("blocks_thread_replies").notNull().default(false),
  cooldownSeconds: integer("cooldown_seconds"),
  cooldownDuration: integer("cooldown_duration"),
  cooldownLimit: integer("cooldown_limit"),
  /** null = 没做过暖贴选择；true = 允许暖贴 */
  warmupEnabled: boolean("warmup_enabled"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const warnings = usersSchema.table(
  "warnings",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    guildId: text("guild_id").notNull(),
    count: integer("count").notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("warnings_user_guild_idx").on(t.userId, t.guildId)],
);

// guild_id 为 null 表示全局黑名单。PG 的主键不能含 null，用两条部分唯一索引。
export const blacklists = usersSchema.table(
  "blacklists",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    guildId: text("guild_id"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("blacklists_global_user_idx")
      .on(t.userId)
      .where(sql`${t.guildId} is null`),
    uniqueIndex("blacklists_guild_user_idx")
      .on(t.guildId, t.userId)
      .where(sql`${t.guildId} is not null`),
    index("blacklists_expires_idx").on(t.expiresAt),
  ],
);

// 旧 global_settings 里的 user_intent:<id>：用户最近一次打开的小应用。
export const activityIntents = usersSchema.table("activity_intents", {
  userId: text("user_id").primaryKey(),
  intent: text("intent").notNull(),
  updatedAt: updatedAt(),
});

/**
 * 有名片用户与小类最近的对话轮次（旧 member_profiles.history）。
 * 攒满一个对话块后整块转成 chat.conversation_blocks 并从这里删掉。
 */
export const memberTurns = usersSchema.table(
  "member_turns",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    /** "user" | "assistant" */
    role: text("role").notNull(),
    text: text("text").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("member_turns_user_id_idx").on(t.userId, t.id)],
);

export const usersTables = {
  affection,
  memoryNotes,
  personaPreferences,
  toolSettings,
  commandSettings,
  threadSettings,
  warnings,
  blacklists,
  activityIntents,
  memberTurns,
};
