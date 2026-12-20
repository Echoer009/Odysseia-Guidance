import type { PgTable } from "drizzle-orm/pg-core";
import {
  abArms,
  abExperiments,
  abFeedback,
  abRoutedReplies,
  abVotes,
  activityIntents,
  affection,
  auditLog,
  balances,
  blackjackDailyStats,
  blackjackGames,
  blacklists,
  channelSettings,
  chunks,
  commandSettings,
  configOverrides,
  contentFilterKeywords,
  conversationBlocks,
  cooldownEvents,
  cooldownState,
  dailyReplyStats,
  dailyStats,
  dailyWarningStats,
  documents,
  globalSettings,
  guildSettings,
  interactionLogs,
  loans,
  memoryNotes,
  memberTurns,
  mutedChannels,
  pendingSubmissions,
  personaPreferences,
  photoEntries,
  scopeInstructions,
  shopItems,
  threadSettings,
  toolSettings,
  tutorialThreadSettings,
  yearlySummaryLog,
  warmupChannels,
  warnings,
  workEvents,
  workStatus,
  guidanceProgress,
} from "@bg/db";
import type { OldDataReader, Row } from "./types.ts";
import {
  mapAffection,
  mapCommandSettings,
  mapGlobalBlacklist,
  mapGuildBlacklist,
  mapMemoryNote,
  mapPersona,
  mapThreadSettings,
  mapToolSettings,
  mapWarning,
  hasThreadSettings,
  parseActivityIntent,
} from "./mappers/users.ts";
import {
  mapBalance,
  mapInteractionLog,
  mapLoan,
  mapShopItem,
} from "./mappers/economy.ts";
import {
  mapChannelSetting,
  mapConfigOverride,
  mapConversationBlock,
  mapCooldownEvent,
  mapCooldownState,
  mapGlobalSetting,
  mapGuildSettings,
  mapMutedChannel,
  mapTutorialThreadSetting,
  mapYearlySummaryLog,
  mapWarmupChannel,
} from "./mappers/chat.ts";
import {
  mapForumChunk,
  mapForumDocument,
  mapGeneralChunk,
  mapGeneralDocument,
  mapMemberChunk,
  mapMemberDocument,
  mapMemberTurns,
  mapPendingSubmission,
  mapTutorialChunk,
  mapTutorialDocument,
} from "./mappers/knowledge.ts";
import {
  mapAbArm,
  mapAbExperiment,
  mapAbFeedback,
  mapAbRoutedReply,
  mapAbVote,
  mapBlackjackDaily,
  mapBlackjackGame,
  mapDailyStats,
  aggregateReplyStats,
  mapDailyWarningStats,
  mapGuidanceProgress,
  mapPhotoEntry,
  mapWorkEvent,
  mapWorkStatus,
} from "./mappers/games.ts";
import { mapAuditLog, mapFilterKeyword } from "./mappers/misc.ts";

export interface Dataset {
  /** CLI --only 使用的名字，等于 pg 的 schema.table */
  key: string;
  qualified: string;
  table: PgTable;
  rows: Row[];
  sequence: boolean;
}

function dataset(
  key: string,
  table: PgTable,
  rows: unknown[],
  sequence = false,
): Dataset {
  return {
    key,
    qualified: key
      .split(".")
      .map((part) => `"${part}"`)
      .join("."),
    table,
    rows: rows as Row[],
    sequence,
  };
}

function mapAll<T>(rows: Row[], fn: (row: Row) => T): T[] {
  return rows.map(fn);
}

export async function buildDatasets(
  reader: OldDataReader,
  seed: { scopeInstructions: Row[] },
  now: Date,
): Promise<Dataset[]> {
  const [
    affectionRows,
    memoryRows,
    personaRows,
    toolRows,
    commandRows,
    coinRows,
    warningRows,
    loanRows,
    shopRows,
    interactionRows,
    memberProfiles,
    memberChunks,
    generalDocs,
    generalChunks,
    tutorialDocs,
    tutorialChunks,
    tutorialSettings,
    forumThreads,
    conversationRows,
    auditRows,
    configOverrideRows,
    keywordRows,
    abExperimentRows,
    abArmRows,
    abRoutedRows,
    abFeedbackRows,
    abVoteRows,
  ] = await Promise.all([
    reader.readPg("user.user_affection"),
    reader.readPg("user.user_memory_notes"),
    reader.readPg("user.user_persona_preference"),
    reader.readPg("user.user_tool_settings"),
    reader.readPg("user.user_command_settings"),
    reader.readPg("economy.user_coins"),
    reader.readPg("user.user_warnings"),
    reader.readPg("economy.coin_loans"),
    reader.readPg("shop.shop_items"),
    reader.readPg("economy.interaction_logs"),
    reader.readPg("community.member_profiles"),
    reader.readPg("community.member_chunks"),
    reader.readPg("general_knowledge.knowledge_documents"),
    reader.readPg("general_knowledge.knowledge_chunks"),
    reader.readPg("tutorials.tutorial_documents"),
    reader.readPg("tutorials.knowledge_chunks"),
    reader.readPg("tutorials.thread_settings"),
    reader.readPg("forum.forum_threads"),
    reader.readPg("conversation.conversation_blocks"),
    reader.readPg("admin.audit_log"),
    reader.readPg("admin.config_overrides"),
    reader.readPg("content_filter.content_filter_keywords"),
    reader.readPg("ab_test.ab_experiments"),
    reader.readPg("ab_test.ab_arms"),
    reader.readPg("ab_test.ab_routed_replies"),
    reader.readPg("ab_test.ab_feedback"),
    reader.readPg("ab_test.ab_votes"),
  ]);

  const [
    globalChatRows,
    channelRows,
    warmupRows,
    mutedRows,
    cooldownRows,
    timestampRows,
    globalSettingRows,
    blacklistRows,
    globalBlacklistRows,
    pendingRows,
    workStatusRows,
    workEventRows,
    blackjackGameRows,
    blackjackDailyRows,
    dailyStatsRows,
    dailyWarningRows,
    modelUsageRows,
    yearlySummaryRows,
    photoRows,
    progressRows,
  ] = await Promise.all([
    reader.readSqlite("chat.db", "global_chat_config"),
    reader.readSqlite("chat.db", "channel_chat_config"),
    reader.readSqlite("chat.db", "warm_up_channels"),
    reader.readSqlite("chat.db", "muted_channels"),
    reader.readSqlite("chat.db", "user_channel_cooldown"),
    reader.readSqlite("chat.db", "user_channel_timestamps"),
    reader.readSqlite("chat.db", "global_settings"),
    reader.readSqlite("chat.db", "blacklisted_users"),
    reader.readSqlite("chat.db", "globally_blacklisted_users"),
    reader.readSqlite("world_book.sqlite3", "pending_entries"),
    reader.readSqlite("chat.db", "user_work_status"),
    reader.readSqlite("chat.db", "work_events"),
    reader.readSqlite("chat.db", "blackjack_games"),
    reader.readSqlite("chat.db", "blackjack_daily_stats"),
    reader.readSqlite("chat.db", "daily_stats"),
    reader.readSqlite("chat.db", "daily_issue_user_warning_stats"),
    reader.readSqlite("chat.db", "daily_model_usage"),
    reader.readSqlite("chat.db", "yearly_summary_log"),
    reader.readSqlite("photo_wall.db", "photo_entries"),
    reader.readSqlite("guidance.db", "user_progress"),
  ]);

  const blacklistsRows: Row[] = [
    ...mapAll(blacklistRows, (row) => mapGuildBlacklist(row, now)),
    ...mapAll(globalBlacklistRows, (row) => mapGlobalBlacklist(row, now)),
  ];

  const intents: Row[] = [];
  for (const row of globalSettingRows) {
    const intent = parseActivityIntent(row);
    if (intent) intents.push(intent);
  }

  const docs: Row[] = [
    ...mapAll(generalDocs, mapGeneralDocument),
    ...mapAll(memberProfiles, mapMemberDocument),
    ...mapAll(tutorialDocs, mapTutorialDocument),
    ...mapAll(forumThreads, mapForumDocument),
  ];
  const chunkRows: Row[] = [
    ...mapAll(generalChunks, mapGeneralChunk),
    ...mapAll(memberChunks, mapMemberChunk),
    ...mapAll(tutorialChunks, mapTutorialChunk),
    ...mapAll(forumThreads, mapForumChunk),
  ];

  const keptGlobals: Row[] = [];
  for (const row of globalSettingRows) {
    const mapped = mapGlobalSetting(row, now);
    if (mapped) keptGlobals.push(mapped);
  }

  return [
    dataset("users.affection", affection, mapAll(affectionRows, mapAffection)),
    dataset("users.memory_notes", memoryNotes, mapAll(memoryRows, mapMemoryNote), true),
    dataset(
      "users.persona_preferences",
      personaPreferences,
      mapAll(personaRows, mapPersona),
    ),
    dataset("users.tool_settings", toolSettings, mapAll(toolRows, mapToolSettings)),
    dataset(
      "users.command_settings",
      commandSettings,
      mapAll(commandRows, mapCommandSettings),
    ),
    dataset(
      "users.thread_settings",
      threadSettings,
      mapAll(coinRows.filter(hasThreadSettings), mapThreadSettings),
    ),
    dataset("users.warnings", warnings, mapAll(warningRows, mapWarning), true),
    dataset("users.blacklists", blacklists, blacklistsRows, true),
    dataset("users.activity_intents", activityIntents, intents),
    dataset(
      "users.member_turns",
      memberTurns,
      memberProfiles.flatMap((row) => mapMemberTurns(row)),
      true,
    ),
    dataset("economy.balances", balances, mapAll(coinRows, mapBalance)),
    // 金币流水不迁移（按决定丢弃）：新库从空表开始记，余额以 balances 为准
    dataset("economy.loans", loans, mapAll(loanRows, mapLoan), true),
    dataset("economy.shop_items", shopItems, mapAll(shopRows, mapShopItem), true),
    dataset(
      "economy.interaction_logs",
      interactionLogs,
      mapAll(interactionRows, mapInteractionLog),
      true,
    ),
    dataset(
      "chat.guild_settings",
      guildSettings,
      mapAll(globalChatRows, mapGuildSettings),
    ),
    dataset(
      "chat.channel_settings",
      channelSettings,
      mapAll(channelRows, mapChannelSetting),
    ),
    dataset(
      "chat.warmup_channels",
      warmupChannels,
      mapAll(warmupRows, mapWarmupChannel),
    ),
    dataset(
      "chat.muted_channels",
      mutedChannels,
      mapAll(mutedRows, mapMutedChannel),
    ),
    dataset(
      "chat.cooldown_state",
      cooldownState,
      mapAll(cooldownRows, mapCooldownState),
    ),
    dataset(
      "chat.cooldown_events",
      cooldownEvents,
      mapAll(timestampRows, mapCooldownEvent),
      true,
    ),
    dataset(
      "chat.scope_instructions",
      scopeInstructions,
      seed.scopeInstructions,
      true,
    ),
    dataset(
      "chat.conversation_blocks",
      conversationBlocks,
      mapAll(conversationRows, mapConversationBlock),
      true,
    ),
    dataset("chat.global_settings", globalSettings, keptGlobals),
    dataset(
      "chat.config_overrides",
      configOverrides,
      mapAll(configOverrideRows, mapConfigOverride),
    ),
    dataset(
      "chat.tutorial_thread_settings",
      tutorialThreadSettings,
      mapAll(tutorialSettings, mapTutorialThreadSetting),
    ),
    dataset(
      "chat.yearly_summary_log",
      yearlySummaryLog,
      mapAll(yearlySummaryRows, mapYearlySummaryLog),
    ),
    dataset("knowledge.documents", documents, docs, true),
    dataset("knowledge.chunks", chunks, chunkRows, true),
    dataset(
      "knowledge.pending_submissions",
      pendingSubmissions,
      mapAll(pendingRows, mapPendingSubmission),
      true,
    ),
    dataset("games.work_status", workStatus, mapAll(workStatusRows, mapWorkStatus)),
    dataset("games.work_events", workEvents, mapAll(workEventRows, mapWorkEvent), true),
    dataset(
      "games.blackjack_games",
      blackjackGames,
      mapAll(blackjackGameRows, mapBlackjackGame),
    ),
    dataset(
      "games.blackjack_daily_stats",
      blackjackDailyStats,
      mapAll(blackjackDailyRows, mapBlackjackDaily),
    ),
    dataset("games.daily_stats", dailyStats, mapAll(dailyStatsRows, mapDailyStats)),
    dataset("games.daily_reply_stats", dailyReplyStats, aggregateReplyStats(modelUsageRows)),
    dataset(
      "games.daily_warning_stats",
      dailyWarningStats,
      mapAll(dailyWarningRows, mapDailyWarningStats),
    ),
    dataset("games.photo_entries", photoEntries, mapAll(photoRows, mapPhotoEntry), true),
    dataset(
      "games.guidance_progress",
      guidanceProgress,
      mapAll(progressRows, mapGuidanceProgress),
      true,
    ),
    dataset(
      "games.ab_experiments",
      abExperiments,
      mapAll(abExperimentRows, mapAbExperiment),
      true,
    ),
    dataset("games.ab_arms", abArms, mapAll(abArmRows, mapAbArm), true),
    dataset(
      "games.ab_routed_replies",
      abRoutedReplies,
      mapAll(abRoutedRows, mapAbRoutedReply),
      true,
    ),
    dataset("games.ab_feedback", abFeedback, mapAll(abFeedbackRows, mapAbFeedback), true),
    dataset("games.ab_votes", abVotes, mapAll(abVoteRows, mapAbVote), true),
    dataset("admin.audit_log", auditLog, mapAll(auditRows, mapAuditLog), true),
    dataset(
      "admin.content_filter_keywords",
      contentFilterKeywords,
      mapAll(keywordRows, mapFilterKeyword),
      true,
    ),
  ];
}
