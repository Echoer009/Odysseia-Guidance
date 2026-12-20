import { describe, expect, it } from "bun:test";
import {
  mapAffection,
  mapCommandSettings,
  mapGlobalBlacklist,
  mapGuildBlacklist,
  mapThreadSettings,
  parseActivityIntent,
} from "../src/mappers/users.ts";
import {
  mapChannelSetting,
  mapConversationBlock,
  mapCooldownEvent,
  mapGlobalSetting,
  mapMutedChannel,
} from "../src/mappers/chat.ts";
import {
  DOC_ID_OFFSET,
  mapForumDocument,
  mapGeneralChunk,
  mapGeneralDocument,
  mapMemberChunk,
  mapMemberDocument,
  mapMemberTurns,
  mapPendingSubmission,
} from "../src/mappers/knowledge.ts";
import {
  mapAbFeedback,
  mapBlackjackGame,
  mapGuidanceProgress,
  mapWorkStatus,
} from "../src/mappers/games.ts";
import { parseDateOnly, parseTimestamp, stringList } from "../src/mappers/values.ts";

describe("old value formats", () => {
  it("parses SQLite/PG timestamps as UTC and keeps date-only values", () => {
    expect(parseTimestamp("2026-11-01 04:08:01")!.toISOString()).toBe(
      "2026-11-01T04:08:01.000Z",
    );
    expect(parseTimestamp("2026-09-14T19:39:41.109539+08:00")!.toISOString()).toBe(
      "2026-09-14T11:39:41.109Z",
    );
    expect(parseTimestamp("2026-12-03")!.toISOString()).toBe(
      "2026-12-03T00:00:00.000Z",
    );
    expect(parseTimestamp(null)).toBeNull();
    expect(parseDateOnly("2026-05-07T12:00:00")).toBe("2026-05-07");
    expect(parseDateOnly("")).toBeNull();
    expect(() => parseTimestamp("not a time")).toThrow();
  });

  it("unwraps legacy json wrappers", () => {
    expect(stringList('{"enabled_tools": ["a", "b"]}', "enabled_tools")).toEqual([
      "a",
      "b",
    ]);
    expect(stringList(["x"], "enabled_tools")).toEqual(["x"]);
    expect(stringList("null", "enabled_tools")).toEqual([]);
  });
});

describe("user mappers", () => {
  it("maps affection dates and thread preferences including null warmup choice", () => {
    expect(
      mapAffection({
        user_id: "u1",
        affection_points: 25,
        daily_affection_gain: 3,
        last_update_date: "2026-12-07",
        last_interaction_date: "2026-12-06",
        last_gift_date: null,
      }),
    ).toMatchObject({
      userId: "u1",
      points: 25,
      dailyGain: 3,
      lastUpdateDate: "2026-12-07",
      lastInteractionDate: "2026-12-06",
      lastGiftDate: null,
    });

    const fixed = mapThreadSettings({
      user_id: 123,
      blocks_thread_replies: 1,
      thread_cooldown_seconds: 30,
      thread_cooldown_duration: null,
      thread_cooldown_limit: null,
      has_withered_sunflower: null,
    });
    expect(fixed).toMatchObject({
      userId: "123",
      blocksThreadReplies: true,
      cooldownSeconds: 30,
      cooldownDuration: null,
      cooldownLimit: null,
      warmupEnabled: null,
    });

    expect(
      mapThreadSettings({
        user_id: "u2",
        blocks_thread_replies: 0,
        thread_cooldown_seconds: null,
        thread_cooldown_duration: 60,
        thread_cooldown_limit: 2,
        has_withered_sunflower: 1,
      }),
    ).toMatchObject({
      cooldownSeconds: null,
      cooldownDuration: 60,
      cooldownLimit: 2,
      warmupEnabled: false,
    });
  });

  it("maps nested enabled_commands and blacklist expiry strings", () => {
    expect(
      mapCommandSettings({
        user_id: "u1",
        enabled_commands: '{"enabled_commands": []}',
      }).enabledCommands,
    ).toEqual([]);
    expect(
      mapGuildBlacklist(
        { user_id: "u1", guild_id: "g1", expires_at: "2026-11-08 07:00:11" },
        new Date("2026-01-01T00:00:00Z"),
      ),
    ).toMatchObject({ guildId: "g1", expiresAt: new Date("2026-11-08T07:00:11Z") });
    expect(
      mapGlobalBlacklist(
        { user_id: "u2", expires_at: "2036-11-05 07:00:11.197390+00:00" },
        new Date("2026-01-01T00:00:00Z"),
      ),
    ).toMatchObject({ guildId: null });
  });

  it("splits user_intent keys out of global settings", () => {
    expect(
      parseActivityIntent({ key: "user_intent:42", value: "guidance" }),
    ).toEqual({ userId: "42", intent: "guidance" });
    expect(parseActivityIntent({ key: "chat_enabled", value: "True" })).toBeNull();
    expect(parseActivityIntent({ key: "user_intent:", value: "guidance" })).toBeNull();
  });
});

describe("chat mappers", () => {
  it("keeps inheritance as null and parses timezone offsets", () => {
    const row = mapChannelSetting({
      guild_id: 1,
      entity_id: 2,
      entity_type: "category",
      is_chat_enabled: null,
      cooldown_seconds: 1200,
      cooldown_duration: null,
      cooldown_limit: null,
    });
    expect(row.chatEnabled).toBeNull();
    expect(row.cooldownSeconds).toBe(1200);
    expect(row.cooldownDuration).toBeNull();

    expect(
      mapMutedChannel({
        channel_id: "9",
        muted_at: "2026-11-08 07:00:11",
        muted_until: "2036-11-05 07:00:11.197390+00:00",
      }).mutedUntil,
    ).toEqual(new Date("2036-11-05T07:00:11.197Z"));
  });

  it("keeps only live global keys and copies the qwen embedding string", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    expect(mapGlobalSetting({ key: "ai_model", value: "x" }, now)).toBeNull();
    expect(
      mapGlobalSetting({ key: "chat_enabled", value: "True" }, now),
    ).toMatchObject({ key: "chat_enabled", value: "True" });

    expect(
      mapConversationBlock({
        id: 1,
        discord_id: "u1",
        conversation_text: "hi",
        start_time: "2026-12-02 17:02:53.656008",
        end_time: "2026-12-02 17:28:03.731547",
        message_count: 2,
        qwen_embedding: "[0.1,0.2]",
        summarized: 0,
      }).embedding,
    ).toBe("[0.1,0.2]");
  });

  it("maps legacy cooldown timestamp rows", () => {
    expect(
      mapCooldownEvent({
        id: 782023,
        user_id: 1,
        channel_id: 2,
        timestamp: "2026-12-05 20:00:01",
      }),
    ).toMatchObject({ id: 782023, occurredAt: new Date("2026-12-05T20:00:01Z") });
  });
});

describe("knowledge mappers", () => {
  it("parses member content_json/source_metadata strings and uses offset ids", () => {
    const doc = mapMemberDocument({
      id: 4,
      external_id: "community_x_1",
      discord_id: "1050307680025198692",
      title: "x",
      full_text: "profile text",
      source_metadata: {
        discord_number_id: "1050307680025198692",
        content_json:
          '{"name":"x","personality":"友好","discord_id":"1050307680025198692"}',
        status: "approved",
      },
      personal_summary: "summary",
      history: [{ role: "user", parts: ["hi"] }],
      personal_message_count: 7,
    });
    expect(doc.id).toBe(DOC_ID_OFFSET.member! + 4);
    expect(doc.authorId).toBe("1050307680025198692");
    expect(doc.metadata).toMatchObject({
      profile: { name: "x", personality: "友好", discord_id: "1050307680025198692" },
      messageCount: 7,
      personalSummary: "summary",
    });
  });

  it("splits member history into turns and drops it from the document", () => {
    const row = {
      id: 4,
      external_id: "community_u1_1",
      discord_id: "u1",
      title: "x",
      full_text: "profile",
      source_metadata: {},
      history: [
        { role: "user", parts: ["hi"], timestamp: "2026-01-01 10:00:00" },
        { role: "model", parts: ["hello", " there"], timestamp: "2026-01-01T10:00:05" },
        { role: "model", parts: ["no time"] },
      ],
      updated_at: "2026-01-02 00:00:00",
    };

    expect(mapMemberTurns(row)).toEqual([
      {
        userId: "u1",
        role: "user",
        text: "hi",
        createdAt: new Date("2026-01-01T10:00:00.000Z"),
      },
      {
        userId: "u1",
        role: "assistant",
        text: "hello there",
        createdAt: new Date("2026-01-01T10:00:05.000Z"),
      },
      {
        userId: "u1",
        role: "assistant",
        text: "no time",
        createdAt: new Date("2026-01-02T00:00:00.000Z"),
      },
    ]);
    expect(mapMemberDocument(row).metadata).not.toHaveProperty("history");
  });

  it("handles empty optional title/tags and embedding arrays", () => {
    const general = mapGeneralDocument({
      id: 1,
      external_id: "g1",
      title: null,
      full_text: "text",
      source_metadata: '{"category":"x"}',
      created_at: "2026-11-11 23:39:07.703007",
    });
    expect(general.title).toBeNull();
    expect(general.metadata).toEqual({ sourceMetadata: { category: "x" } });

    expect(
      mapGeneralChunk({
        id: 2,
        document_id: 1,
        chunk_index: 0,
        chunk_text: "chunk",
        qwen_embedding: [0.1, -0.2],
      }).embedding,
    ).toBe("[0.1,-0.2]");

    expect(
      mapMemberChunk({
        id: 3,
        profile_id: 4,
        chunk_index: 0,
        chunk_text: "c",
        qwen_embedding: null,
      }),
    ).toMatchObject({ documentId: DOC_ID_OFFSET.member! + 4, embedding: null });
  });

  it("maps forum docs and pending submissions", () => {
    const forum = mapForumDocument({
      id: 7731,
      thread_id: "1446345993070186589",
      thread_name: "t",
      content: "body",
      author_id: 1,
      author_name: "a",
      category_name: "世界书",
      channel_id: 2,
      guild_id: 3,
      // postgres 驱动读 timestamp 列返回 Date，不是字符串
      created_at: new Date("2025-12-05T11:42:36.557Z"),
      source_metadata: null,
    });
    expect(forum).toMatchObject({
      kind: "forum_thread",
      externalId: "1446345993070186589",
      threadId: "1446345993070186589",
      createdAt: new Date("2025-12-05T11:42:36.557Z"),
      metadata: { createdAt: "2025-12-05T11:42:36.557Z" },
    });

    expect(
      mapPendingSubmission({
        id: 1,
        entry_type: "general_knowledge",
        data_json: '{"title":"测试"}',
        message_id: 10,
        channel_id: 11,
        guild_id: 12,
        proposer_id: 13,
        status: "pending",
        created_at: "2025-09-14 19:39:41",
        expires_at: "2025-09-14T19:40:41.109539",
      }),
    ).toMatchObject({
      entryType: "general_knowledge",
      data: { title: "测试" },
      expiresAt: new Date("2025-09-14T19:40:41.109Z"),
    });
  });
});

describe("games mappers", () => {
  it("maps work dates, JSON state and AB feedback variants", () => {
    expect(
      mapWorkStatus({
        user_id: "84325830372626432",
        last_work_timestamp: "2026-01-26 13:04:16.075434+00:00",
        consecutive_work_days: 1,
        last_streak_date: "2026-01-26",
        last_sell_body_timestamp: null,
        work_count_today: 1,
        sell_body_count_today: 1,
        last_count_date: "2026-01-26",
        total_sell_body_count: 6,
      }),
    ).toMatchObject({
      userId: "84325830372626432",
      lastStreakDate: "2026-01-26",
      lastSellBodyTimestamp: null,
    });

    expect(
      mapBlackjackGame({
        user_id: "u",
        bet_amount: 10,
        game_state: "player_turn",
        deck: "[1,2]",
        player_hand: null,
        dealer_hand: null,
      }).gameState,
    ).toBe("player_turn");
    expect(
      mapBlackjackGame({
        user_id: "u",
        bet_amount: 10,
        game_state: '{"turn":"player"}',
        deck: "[1,2]",
        player_hand: null,
        dealer_hand: null,
      }).gameState,
    ).toEqual({ turn: "player" });
    expect(
      mapAbFeedback({ id: 1, reply_id: 2, user_id: 3, reasons: '["太机械"]' }).reasons,
    ).toEqual(["太机械"]);
    expect(
      mapGuidanceProgress({
        progress_id: 1,
        user_id: 2,
        guild_id: 3,
        status: "pending_selection",
        guidance_stage: "stage_1_pending",
        selected_tags_json: null,
        generated_path_json: '{"a":1}',
        completed_path_json: null,
        current_step: 1,
        remaining_path_json: null,
      }),
    ).toMatchObject({ generatedPath: { a: 1 }, currentStep: 1 });
  });
});
