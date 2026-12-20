import {
  bigint,
  bigserial,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgSchema,
  real,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const gamesSchema = pgSchema("games");

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

export const workStatus = gamesSchema.table("work_status", {
  userId: text("user_id").primaryKey(),
  lastWorkTimestamp: timestamp("last_work_timestamp", { withTimezone: true }),
  consecutiveWorkDays: integer("consecutive_work_days").notNull().default(0),
  lastStreakDate: date("last_streak_date"),
  lastSellBodyTimestamp: timestamp("last_sell_body_timestamp", { withTimezone: true }),
  workCountToday: integer("work_count_today").notNull().default(0),
  sellBodyCountToday: integer("sell_body_count_today").notNull().default(0),
  lastCountDate: date("last_count_date"),
  totalSellBodyCount: integer("total_sell_body_count").notNull().default(0),
  updatedAt: updatedAt(),
});

export const workEvents = gamesSchema.table(
  "work_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    eventType: text("event_type").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    rewardRangeMin: integer("reward_range_min").notNull(),
    rewardRangeMax: integer("reward_range_max").notNull(),
    goodEventDescription: text("good_event_description"),
    goodEventModifier: real("good_event_modifier"),
    badEventDescription: text("bad_event_description"),
    badEventModifier: real("bad_event_modifier"),
    enabled: boolean("enabled").notNull().default(true),
    createdBy: text("custom_event_by"),
    createdAt: createdAt(),
  },
  (t) => [index("work_events_type_idx").on(t.eventType, t.enabled)],
);

export const blackjackGames = gamesSchema.table("blackjack_games", {
  userId: text("user_id").primaryKey(),
  betAmount: integer("bet_amount").notNull(),
  gameState: jsonb("game_state").notNull(),
  deck: jsonb("deck"),
  playerHand: jsonb("player_hand"),
  dealerHand: jsonb("dealer_hand"),
  createdAt: createdAt(),
});

export const blackjackDailyStats = gamesSchema.table("blackjack_daily_stats", {
  statDate: date("stat_date").primaryKey(),
  netWinLoss: bigint("net_win_loss", { mode: "number" }).notNull().default(0),
});

export const dailyStats = gamesSchema.table("daily_stats", {
  statDate: date("stat_date").primaryKey(),
  issueUserWarningCount: integer("issue_user_warning_count").notNull().default(0),
  confessionCount: integer("confession_count").notNull().default(0),
  feedingCount: integer("feeding_count").notNull().default(0),
  tarotReadingCount: integer("tarot_reading_count").notNull().default(0),
  forumSearchCount: integer("forum_search_count").notNull().default(0),
});

export const dailyWarningStats = gamesSchema.table("daily_warning_stats", {
  statDate: date("stat_date").primaryKey(),
  issueUserWarningCount: integer("issue_user_warning_count").notNull().default(0),
});

/** 每天小类回复了多少次（旧 daily_model_usage 按日期合计，不分模型）；日记用 */
export const dailyReplyStats = gamesSchema.table("daily_reply_stats", {
  statDate: date("stat_date").primaryKey(),
  replyCount: integer("reply_count").notNull().default(0),
});

export const riddleStates = gamesSchema.table("riddle_states", {
  userId: text("user_id").primaryKey(),
  currentRiddleId: text("current_riddle_id"),
  wrongCount: integer("wrong_count").notNull().default(0),
  streak: integer("streak").notNull().default(0),
  dailyCount: integer("daily_count").notNull().default(0),
  dailyDate: text("daily_date").notNull().default(""),
  totalSolved: integer("total_solved").notNull().default(0),
});

export const riddleLog = gamesSchema.table(
  "riddle_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    riddleId: text("riddle_id").notNull(),
    solved: boolean("solved").notNull().default(false),
    coinsDelta: integer("coins_delta").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("riddle_log_user_created_idx").on(t.userId, t.createdAt)],
);

export const photoEntries = gamesSchema.table(
  "photo_entries",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    displayName: text("display_name").notNull(),
    blessing: text("blessing").notNull(),
    xRatio: real("x_ratio").notNull(),
    yRatio: real("y_ratio").notNull(),
    scale: real("scale").notNull().default(1),
    avatarPath: text("avatar_path"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("photo_entries_user_idx").on(t.userId)],
);

/** 旧 guidance.db 的 user_progress；功能已停用，仅保留历史进度。 */
export const guidanceProgress = gamesSchema.table(
  "guidance_progress",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    guildId: text("guild_id").notNull(),
    status: text("status").notNull(),
    stage: text("guidance_stage"),
    selectedTags: jsonb("selected_tags"),
    generatedPath: jsonb("generated_path"),
    completedPath: jsonb("completed_path"),
    currentStep: integer("current_step"),
    remainingPath: jsonb("remaining_path"),
  },
  (t) => [uniqueIndex("guidance_progress_user_guild_idx").on(t.userId, t.guildId)],
);

// 旧 ab_test.*：抽臂功能已废弃，数据保留用于回看实验记录。
export const abExperiments = gamesSchema.table("ab_experiments", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  name: text("name").notNull(),
  note: text("note"),
  enabled: boolean("enabled").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const abArms = gamesSchema.table(
  "ab_arms",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    experimentId: bigint("experiment_id", { mode: "number" }).notNull(),
    label: text("label").notNull(),
    modelFullId: text("model_full_id").notNull(),
    trafficPercent: integer("traffic_percent").notNull().default(10),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index("ab_arms_experiment_idx").on(t.experimentId)],
);

export const abRoutedReplies = gamesSchema.table(
  "ab_routed_replies",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    experimentId: bigint("experiment_id", { mode: "number" }).notNull(),
    armId: bigint("arm_id", { mode: "number" }).notNull(),
    messageId: text("message_id").notNull(),
    channelId: text("channel_id").notNull(),
    guildId: text("guild_id"),
    triggerUserId: text("trigger_user_id").notNull(),
    questionText: text("question_text").notNull(),
    replyText: text("reply_text").notNull(),
    modelFullId: text("model_full_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("ab_routed_replies_message_idx").on(t.messageId)],
);

export const abFeedback = gamesSchema.table("ab_feedback", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  replyId: bigint("reply_id", { mode: "number" }).notNull(),
  userId: text("user_id").notNull(),
  reasons: jsonb("reasons").$type<string[]>(),
  freeText: text("free_text"),
  createdAt: createdAt(),
});

export const abVotes = gamesSchema.table(
  "ab_votes",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    replyId: bigint("reply_id", { mode: "number" }).notNull(),
    voterId: text("voter_id").notNull(),
    vote: smallint("vote").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("ab_votes_reply_voter_idx").on(t.replyId, t.voterId)],
);

/** 节日阵营贡献流水；排行榜按 (festival_id, faction_id) 聚合。 */
export const festivalContributions = gamesSchema.table(
  "festival_contributions",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    festivalId: text("festival_id").notNull(),
    factionId: text("faction_id").notNull(),
    userId: text("user_id").notNull(),
    itemId: text("item_id").notNull(),
    points: integer("points").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("festival_contributions_faction_idx").on(t.festivalId, t.factionId)],
);

export const gamesTables = {
  workStatus,
  workEvents,
  blackjackGames,
  blackjackDailyStats,
  dailyStats,
  dailyWarningStats,
  dailyReplyStats,
  riddleStates,
  riddleLog,
  photoEntries,
  guidanceProgress,
  abExperiments,
  abArms,
  abRoutedReplies,
  abFeedback,
  abVotes,
  festivalContributions,
};
