import { halfvec1024 } from "./vector.ts";
import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export const chatSchema = pgSchema("chat");

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

export const guildSettings = chatSchema.table("guild_settings", {
  guildId: text("guild_id").primaryKey(),
  chatEnabled: boolean("chat_enabled").notNull().default(true),
  warmupEnabled: boolean("warmup_enabled").notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// 旧 channel_chat_config：可空字段表示“继承上级”，category/channel 共用一张表。
export const channelSettings = chatSchema.table(
  "channel_settings",
  {
    guildId: text("guild_id").notNull(),
    entityId: text("entity_id").notNull(),
    entityType: text("entity_type").notNull(),
    chatEnabled: boolean("chat_enabled"),
    cooldownSeconds: integer("cooldown_seconds"),
    cooldownDuration: integer("cooldown_duration"),
    cooldownLimit: integer("cooldown_limit"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.guildId, t.entityId] })],
);

export const warmupChannels = chatSchema.table(
  "warmup_channels",
  {
    guildId: text("guild_id").notNull(),
    channelId: text("channel_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.guildId, t.channelId] })],
);

export const mutedChannels = chatSchema.table("muted_channels", {
  channelId: text("channel_id").primaryKey(),
  mutedAt: timestamp("muted_at", { withTimezone: true }).notNull().defaultNow(),
  mutedUntil: timestamp("muted_until", { withTimezone: true }),
});

export const cooldownState = chatSchema.table(
  "cooldown_state",
  {
    userId: text("user_id").notNull(),
    channelId: text("channel_id").notNull(),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.channelId] })],
);

export const cooldownEvents = chatSchema.table(
  "cooldown_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    channelId: text("channel_id").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("cooldown_events_user_channel_time_idx").on(
      t.userId,
      t.channelId,
      t.occurredAt,
    ),
  ],
);

export const scopeInstructions = chatSchema.table(
  "scope_instructions",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    scopeType: text("scope_type").notNull(),
    scopeId: text("scope_id").notNull(),
    content: text("content").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    updatedBy: text("updated_by"),
    updatedAt: updatedAt(),
  },
  (t) => [index("scope_instructions_scope_idx").on(t.scopeType, t.scopeId, t.enabled)],
);

export const conversationBlocks = chatSchema.table(
  "conversation_blocks",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    discordId: text("discord_id").notNull(),
    conversationText: text("conversation_text").notNull(),
    startTime: timestamp("start_time", { withTimezone: true }).notNull(),
    endTime: timestamp("end_time", { withTimezone: true }).notNull(),
    messageCount: integer("message_count").notNull().default(0),
    embedding: halfvec1024("embedding"),
    summarized: boolean("summarized").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("conversation_blocks_discord_idx").on(t.discordId),
    index("conversation_blocks_start_idx").on(t.startTime),
    index("conversation_blocks_embedding_hnsw")
      .using("hnsw", t.embedding.op("halfvec_cosine_ops"))
      .with({ m: 16, ef_construction: 64 }),
  ],
);

// 旧 global_settings 是异构键值对，拆成列会变成大量稀疏字段，保留 KV。
export const globalSettings = chatSchema.table("global_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: updatedAt(),
});

// 旧 admin.config_overrides；value 是任意 JSON。
export const configOverrides = chatSchema.table("config_overrides", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: updatedAt(),
});

export const tutorialThreadSettings = chatSchema.table("tutorial_thread_settings", {
  threadId: text("thread_id").primaryKey(),
  searchMode: text("search_mode").notNull().default("ISOLATED"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** 年度总结生成记录：每人每年限 3 次，按 (user_id, year) 计数，不能加唯一约束。 */
export const yearlySummaryLog = chatSchema.table(
  "yearly_summary_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    year: integer("year").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("yearly_summary_log_user_year_idx").on(t.userId, t.year)],
);

/**
 * 节日运行时状态；节日内容本身是代码里的定义（packages/festival）。
 * 每列为 null 表示“按定义自动”。
 */
export const festivalState = chatSchema.table("festival_state", {
  festivalId: text("festival_id").primaryKey(),
  /** 管理员强制开/关；null = 按时间窗自动 */
  enabled: boolean("enabled"),
  /** 管理员钉住的阶段；null = 按时间自动切换 */
  forcedPhaseId: text("forced_phase_id"),
  /** 管理员钉住的阵营人设；null = 用结算出的胜者（有的话） */
  forcedFactionId: text("forced_faction_id"),
  winnerFactionId: text("winner_faction_id"),
  settledAt: timestamp("settled_at", { withTimezone: true }),
  updatedAt: updatedAt(),
});

export const chatTables = {
  guildSettings,
  channelSettings,
  warmupChannels,
  mutedChannels,
  cooldownState,
  cooldownEvents,
  scopeInstructions,
  conversationBlocks,
  globalSettings,
  configOverrides,
  tutorialThreadSettings,
  yearlySummaryLog,
  festivalState,
};
