import { describe, expect, it } from "bun:test";
import {
  mapMemoryNote,
  mapPersona,
  mapToolSettings,
  mapWarning,
} from "../src/mappers/users.ts";
import { mapInteractionLog, mapLoan, mapShopItem } from "../src/mappers/economy.ts";
import {
  mapCooldownState,
  mapConfigOverride,
  mapTutorialThreadSetting,
} from "../src/mappers/chat.ts";
import {
  mapForumChunk,
  mapTutorialChunk,
  mapTutorialDocument,
} from "../src/mappers/knowledge.ts";
import {
  mapAbArm,
  mapAbExperiment,
  mapAbRoutedReply,
  mapAbVote,
  mapBlackjackDaily,
  mapDailyStats,
  mapDailyWarningStats,
  mapPhotoEntry,
  mapWorkEvent,
} from "../src/mappers/games.ts";
import { mapAuditLog, mapFilterKeyword } from "../src/mappers/misc.ts";

describe("remaining mapper coverage", () => {
  it("maps user settings and warnings", () => {
    expect(
      mapMemoryNote({
        id: 2127,
        user_id: "u",
        category: "positive_event",
        content: "c",
        created_at: "2026-09-23 06:06:27.697807",
        updated_at: null,
      }),
    ).toMatchObject({ id: 2127, category: "positive_event", updatedAt: undefined });
    expect(mapPersona({ user_id: "u", persona_style: null }).style).toBe("default");
    expect(
      mapToolSettings({ user_id: "u", enabled_tools: '{"enabled_tools":["a"]}' })
        .enabledTools,
    ).toEqual(["a"]);
    expect(
      mapWarning({
        id: 2,
        user_id: "u",
        guild_id: "g",
        warning_count: 0,
        updated_at: "2026-04-03 08:31:25.617451",
      }),
    ).toMatchObject({ count: 0, guildId: "g" });
  });

  it("maps economy rows including JSON cg_url and null paid_at", () => {
    expect(
      mapLoan({ id: 1, user_id: "u", amount: 300, status: null, paid_at: null }),
    ).toMatchObject({ amount: 300, status: "active", paidAt: null });
    expect(
      mapShopItem({
        id: 41,
        name: "枯萎向日葵",
        description: null,
        price: 0,
        category: "物品",
        target: null,
        effect_id: "disable",
        cg_url: '["https://a"]',
        is_available: 0,
      }),
    ).toMatchObject({
      description: null,
      target: "self",
      cgUrl: ["https://a"],
      available: false,
    });
    expect(
      mapInteractionLog({
        id: 1,
        user_id: "u",
        interaction_type: "confession",
        timestamp: "2026-04-03 08:29:09.203784",
      }).type,
    ).toBe("confession");
  });

  it("maps cooldown state, config override and tutorial mode", () => {
    expect(
      mapCooldownState({
        user_id: "u",
        channel_id: "c",
        last_message_timestamp: "2026-11-01 04:08:01",
      }).lastMessageAt,
    ).toEqual(new Date("2026-11-01T04:08:01Z"));
    expect(
      mapConfigOverride({
        key: "persona.variant.gentle.default.system_prompt",
        value: '"hello"',
        updated_at: null,
      }),
    ).toMatchObject({ value: "hello" });
    expect(
      mapTutorialThreadSetting({
        thread_id: "t",
        search_mode: "PRIORITY",
        created_at: "2026-02-10T18:19:55.664146",
      }).searchMode,
    ).toBe("PRIORITY");
  });

  it("maps tutorial/forum chunks and tutorial docs", () => {
    expect(
      mapTutorialDocument({
        id: 1,
        title: "规则",
        category: null,
        source_url: null,
        author: "System",
        tags: '["规则"]',
        original_content: "body",
        author_id: null,
        thread_id: null,
        created_at: "2026-01-01 00:00:00",
      }),
    ).toMatchObject({ kind: "tutorial", metadata: { tags: ["规则"], category: null } });
    expect(
      mapTutorialChunk({
        id: 156,
        document_id: 21,
        chunk_text: "c",
        chunk_order: 2,
        qwen_embedding: "[0.1]",
      }),
    ).toMatchObject({ chunkIndex: 2, embedding: "[0.1]" });
    expect(
      mapForumChunk({
        id: 7,
        content: "首楼",
        qwen_embedding: null,
        created_at: "2025-12-05 11:42:36.557",
      }),
    ).toMatchObject({ chunkIndex: 0, embedding: null });
  });

  it("maps remaining game rows", () => {
    expect(
      mapWorkEvent({
        event_id: 1,
        event_type: "work",
        name: "n",
        description: "d",
        reward_range_min: 50,
        reward_range_max: 90,
        good_event_description: null,
        good_event_modifier: null,
        bad_event_description: null,
        bad_event_modifier: null,
        is_enabled: 1,
        custom_event_by: null,
        created_at: "2025-11-11 10:09:23.369870",
      }),
    ).toMatchObject({ id: 1, goodEventModifier: null, enabled: true });
    expect(
      mapBlackjackDaily({ stat_date: "2026-01-11", net_win_loss: 21997 }).netWinLoss,
    ).toBe(21997);
    expect(mapDailyStats({ stat_date: "2026-01-13" })).toMatchObject({
      confessionCount: 0,
      forumSearchCount: 0,
    });
    expect(
      mapDailyWarningStats({
        stat_date: "2026-01-13",
        issue_user_warning_count: 11,
      }).issueUserWarningCount,
    ).toBe(11);
    expect(
      mapPhotoEntry({
        id: 3,
        user_id: "u",
        display_name: "n",
        blessing: "b",
        x_ratio: 0.5,
        y_ratio: 0.6,
        scale: null,
        avatar_path: null,
        created_at: "2026-09-24 16:38:09",
      }),
    ).toMatchObject({ scale: 1, avatarPath: null });
  });

  it("maps archived AB rows", () => {
    expect(
      mapAbExperiment({
        id: 1,
        name: "exp",
        note: "",
        enabled: 0,
        created_at: "2026-08-29 17:34:06.387303",
      }).enabled,
    ).toBe(false);
    expect(
      mapAbArm({
        id: 1,
        experiment_id: 1,
        label: "GLM",
        model_full_id: "zai:glm",
        traffic_percent: 5,
        enabled: 1,
      }),
    ).toMatchObject({ trafficPercent: 5, enabled: true });
    expect(
      mapAbRoutedReply({
        id: 1,
        experiment_id: 1,
        arm_id: 1,
        message_id: "1543312965346791548",
        channel_id: "1472415443078742188",
        guild_id: null,
        trigger_user_id: "1450791555697868800",
        question_text: "q",
        reply_text: "r",
        model_full_id: "m",
      }),
    ).toMatchObject({ guildId: null, messageId: "1543312965346791548" });
    expect(
      mapAbVote({ id: 1, reply_id: 3, voter_id: "v", vote: -1, updated_at: null })
        .vote,
    ).toBe(-1);
  });

  it("maps admin rows", () => {
    expect(
      mapAuditLog({
        id: 1,
        user_id: "u",
        action: "update",
        target_type: "ab_experiment",
        target_id: null,
        detail: { enabled: true },
        created_at: "2026-08-29 18:48:06.350158",
      }),
    ).toMatchObject({ targetId: "", detail: { enabled: true } });
    expect(
      mapFilterKeyword({ id: 1, keyword: "k", is_ignored: 0 }).ignored,
    ).toBe(false);
  });
});
