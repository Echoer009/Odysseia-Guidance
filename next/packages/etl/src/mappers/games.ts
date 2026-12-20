import type {
  abArms,
  abExperiments,
  abFeedback,
  abRoutedReplies,
  abVotes,
  blackjackDailyStats,
  blackjackGames,
  dailyReplyStats,
  dailyStats,
  dailyWarningStats,
  guidanceProgress,
  photoEntries,
  workEvents,
  workStatus,
} from "@bg/db";
import type { Row } from "../types.ts";
import {
  asBool,
  asNumber,
  asString,
  parseDateOnly,
  parseJson,
  parseJsonOrText,
  parseTimestamp,
  requireString,
} from "./values.ts";

export function mapWorkStatus(row: Row): typeof workStatus.$inferInsert {
  return {
    userId: requireString(row["user_id"], "user_id"),
    lastWorkTimestamp: parseTimestamp(row["last_work_timestamp"]),
    consecutiveWorkDays: asNumber(row["consecutive_work_days"]),
    lastStreakDate: parseDateOnly(row["last_streak_date"]),
    lastSellBodyTimestamp: parseTimestamp(row["last_sell_body_timestamp"]),
    workCountToday: asNumber(row["work_count_today"]),
    sellBodyCountToday: asNumber(row["sell_body_count_today"]),
    lastCountDate: parseDateOnly(row["last_count_date"]),
    totalSellBodyCount: asNumber(row["total_sell_body_count"]),
  };
}

export function mapWorkEvent(row: Row): typeof workEvents.$inferInsert {
  return {
    id: asNumber(row["event_id"]),
    eventType: requireString(row["event_type"], "event_type"),
    name: requireString(row["name"], "name"),
    description: requireString(row["description"], "description"),
    rewardRangeMin: asNumber(row["reward_range_min"]),
    rewardRangeMax: asNumber(row["reward_range_max"]),
    goodEventDescription: asString(row["good_event_description"]),
    goodEventModifier:
      row["good_event_modifier"] === null ? null : asNumber(row["good_event_modifier"]),
    badEventDescription: asString(row["bad_event_description"]),
    badEventModifier:
      row["bad_event_modifier"] === null ? null : asNumber(row["bad_event_modifier"]),
    enabled: asBool(row["is_enabled"], true),
    createdBy: asString(row["custom_event_by"]),
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
  };
}

export function mapBlackjackGame(row: Row): typeof blackjackGames.$inferInsert {
  return {
    userId: requireString(row["user_id"], "user_id"),
    betAmount: asNumber(row["bet_amount"]),
    gameState: parseJsonOrText(row["game_state"]),
    deck: parseJson(row["deck"]),
    playerHand: parseJson(row["player_hand"]),
    dealerHand: parseJson(row["dealer_hand"]),
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
  };
}

export function mapBlackjackDaily(
  row: Row,
): typeof blackjackDailyStats.$inferInsert {
  return {
    statDate: requireString(row["stat_date"], "stat_date"),
    netWinLoss: asNumber(row["net_win_loss"]),
  };
}

export function mapDailyStats(row: Row): typeof dailyStats.$inferInsert {
  return {
    statDate: requireString(row["stat_date"], "stat_date"),
    issueUserWarningCount: asNumber(row["issue_user_warning_count"]),
    confessionCount: asNumber(row["confession_count"]),
    feedingCount: asNumber(row["feeding_count"]),
    tarotReadingCount: asNumber(row["tarot_reading_count"]),
    forumSearchCount: asNumber(row["forum_search_count"]),
  };
}

export function mapDailyWarningStats(
  row: Row,
): typeof dailyWarningStats.$inferInsert {
  return {
    statDate: requireString(row["stat_date"], "stat_date"),
    issueUserWarningCount: asNumber(row["issue_user_warning_count"]),
  };
}

/** 旧 daily_model_usage 一天一个模型一行；新表只要每天合计 */
export function aggregateReplyStats(rows: Row[]): (typeof dailyReplyStats.$inferInsert)[] {
  const byDate = new Map<string, number>();
  for (const row of rows) {
    const date = requireString(row["usage_date"], "usage_date");
    byDate.set(date, (byDate.get(date) ?? 0) + asNumber(row["usage_count"]));
  }
  return [...byDate].map(([statDate, replyCount]) => ({ statDate, replyCount }));
}

export function mapPhotoEntry(row: Row): typeof photoEntries.$inferInsert {
  return {
    id: asNumber(row["id"]),
    userId: requireString(row["user_id"], "user_id"),
    displayName: requireString(row["display_name"], "display_name"),
    blessing: requireString(row["blessing"], "blessing"),
    xRatio: asNumber(row["x_ratio"]),
    yRatio: asNumber(row["y_ratio"]),
    scale: row["scale"] === null ? 1 : asNumber(row["scale"], 1),
    avatarPath: asString(row["avatar_path"]),
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
  };
}

export function mapGuidanceProgress(
  row: Row,
): typeof guidanceProgress.$inferInsert {
  return {
    id: asNumber(row["progress_id"]),
    userId: requireString(row["user_id"], "user_id"),
    guildId: requireString(row["guild_id"], "guild_id"),
    status: requireString(row["status"], "status"),
    stage: asString(row["guidance_stage"]),
    selectedTags: parseJson(row["selected_tags_json"]),
    generatedPath: parseJson(row["generated_path_json"]),
    completedPath: parseJson(row["completed_path_json"]),
    currentStep:
      row["current_step"] === null ? null : asNumber(row["current_step"]),
    remainingPath: parseJson(row["remaining_path_json"]),
  };
}

export function mapAbExperiment(row: Row): typeof abExperiments.$inferInsert {
  return {
    id: asNumber(row["id"]),
    name: requireString(row["name"], "name"),
    note: asString(row["note"]),
    enabled: asBool(row["enabled"]),
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
    updatedAt: parseTimestamp(row["updated_at"]) ?? undefined,
  };
}

export function mapAbArm(row: Row): typeof abArms.$inferInsert {
  return {
    id: asNumber(row["id"]),
    experimentId: asNumber(row["experiment_id"]),
    label: requireString(row["label"], "label"),
    modelFullId: requireString(row["model_full_id"], "model_full_id"),
    trafficPercent: asNumber(row["traffic_percent"], 10),
    enabled: asBool(row["enabled"], true),
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
  };
}

export function mapAbRoutedReply(
  row: Row,
): typeof abRoutedReplies.$inferInsert {
  return {
    id: asNumber(row["id"]),
    experimentId: asNumber(row["experiment_id"]),
    armId: asNumber(row["arm_id"]),
    messageId: requireString(row["message_id"], "message_id"),
    channelId: requireString(row["channel_id"], "channel_id"),
    guildId: asString(row["guild_id"]),
    triggerUserId: requireString(row["trigger_user_id"], "trigger_user_id"),
    questionText: requireString(row["question_text"], "question_text"),
    replyText: requireString(row["reply_text"], "reply_text"),
    modelFullId: requireString(row["model_full_id"], "model_full_id"),
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
  };
}

export function mapAbFeedback(row: Row): typeof abFeedback.$inferInsert {
  return {
    id: asNumber(row["id"]),
    replyId: asNumber(row["reply_id"]),
    userId: requireString(row["user_id"], "user_id"),
    reasons: parseJson(row["reasons"]) as string[] | null,
    freeText: asString(row["free_text"]),
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
  };
}

export function mapAbVote(row: Row): typeof abVotes.$inferInsert {
  return {
    id: asNumber(row["id"]),
    replyId: asNumber(row["reply_id"]),
    voterId: requireString(row["voter_id"], "voter_id"),
    vote: asNumber(row["vote"]),
    updatedAt: parseTimestamp(row["updated_at"]) ?? undefined,
  };
}
