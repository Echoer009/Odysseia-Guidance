import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  balances,
  blackjackDailyStats,
  chunks,
  closeTestDb,
  createTestDb,
  documents,
  memberTurns,
  scopeInstructions,
  transactions,
  type Db,
} from "@bg/db";
import { runEtl } from "../src/run.ts";
import { MemoryReader } from "../src/readers/memory.ts";
import {
  THREAD_1532370046628794448,
  scopeInstructionSeed,
} from "../src/seed.ts";
import { verifyDatasets } from "../src/verify.ts";
import { buildDatasets } from "../src/datasets.ts";
import { eq } from "drizzle-orm";

// 生产列是 halfvec(1024)，测试数据必须同维度。
const vec = (x: number): string => `[${Array(1024).fill(x).join(",")}]`;

let db: Db;

beforeEach(async () => {
  db = await createTestDb();
});

afterEach(async () => {
  await closeTestDb(db);
});

function readerWithData(): MemoryReader {
  return new MemoryReader(
    {
      "user.user_affection": [
        {
          id: 1,
          user_id: "u1",
          affection_points: 25,
          daily_affection_gain: 0,
          last_update_date: "2026-12-07",
          last_interaction_date: "2026-12-06",
          last_gift_date: null,
        },
      ],
      "economy.user_coins": [
        {
          id: 1,
          user_id: "u1",
          balance: 120,
          last_daily_message_date: "2026-12-02",
          last_red_envelope_date: null,
          coffee_effect_expires_at: null,
          has_withered_sunflower: null,
          blocks_thread_replies: 0,
          thread_cooldown_seconds: null,
          thread_cooldown_duration: 60,
          thread_cooldown_limit: 2,
        },
        {
          id: 2,
          user_id: "u2",
          balance: -20,
          last_daily_message_date: null,
          last_red_envelope_date: null,
          coffee_effect_expires_at: null,
          has_withered_sunflower: 1,
          blocks_thread_replies: 1,
          thread_cooldown_seconds: 30,
          thread_cooldown_duration: null,
          thread_cooldown_limit: null,
        },
      ],
      "community.member_profiles": [
        {
          id: 4,
          external_id: "community_u1_1",
          discord_id: "u1",
          title: "小明",
          full_text: "profile",
          source_metadata: {
            content_json: '{"name":"小明","discord_id":"u1"}',
            status: "approved",
          },
          personal_summary: "summary",
          history: [
            { role: "user", parts: ["hi"], timestamp: "2026-01-01 10:00:00" },
            { role: "model", parts: ["hello"], timestamp: "2026-01-01 10:00:05" },
          ],
          personal_message_count: 2,
          created_at: "2026-01-01 00:00:00",
          updated_at: "2026-01-02 00:00:00",
        },
      ],
      "community.member_chunks": [
        {
          id: 10,
          profile_id: 4,
          chunk_index: 0,
          chunk_text: "chunk a",
          qwen_embedding: vec(0.1),
          created_at: "2026-01-01 00:00:00",
        },
        {
          id: 11,
          profile_id: 4,
          chunk_index: 1,
          chunk_text: "chunk b",
          qwen_embedding: null,
          created_at: "2026-01-01 00:00:00",
        },
      ],
      "general_knowledge.knowledge_documents": [
        {
          id: 7,
          external_id: "gk_7",
          title: "概念",
          full_text: "definition",
          source_metadata: { category: "x" },
          created_at: "2026-01-01 00:00:00",
          updated_at: "2026-01-01 00:00:00",
        },
      ],
      "general_knowledge.knowledge_chunks": [
        {
          id: 8,
          document_id: 7,
          chunk_index: 0,
          chunk_text: "definition",
          qwen_embedding: vec(0.3),
          created_at: "2026-01-01 00:00:00",
        },
      ],
      "tutorials.tutorial_documents": [],
      "tutorials.knowledge_chunks": [],
      "forum.forum_threads": [],
      "admin.audit_log": [],
    },
    {
      "chat.db/global_chat_config": [
        { guild_id: 1, chat_enabled: 1, warm_up_enabled: 0, api_fallback_enabled: 1 },
      ],
      "chat.db/channel_chat_config": [
        {
          config_id: 1,
          guild_id: 1,
          entity_id: 2,
          entity_type: "category",
          is_chat_enabled: null,
          cooldown_seconds: 1200,
          cooldown_duration: null,
          cooldown_limit: null,
        },
      ],
      "chat.db/global_settings": [
        { key: "chat_enabled", value: "True" },
        { key: "ai_model", value: "glm" },
        { key: "user_intent:u1", value: "guidance" },
      ],
      "chat.db/blacklisted_users": [
        { user_id: 3, guild_id: 1, expires_at: "2026-12-31 00:00:00" },
      ],
      "chat.db/globally_blacklisted_users": [
        { user_id: 4, expires_at: "2026-12-31 00:00:00" },
      ],
      "world_book.sqlite3/pending_entries": [
        {
          id: 1,
          entry_type: "general_knowledge",
          data_json: '{"title":"投稿"}',
          message_id: 10,
          channel_id: 11,
          guild_id: 1,
          proposer_id: 12,
          status: "pending",
          created_at: "2026-01-01 00:00:00",
          expires_at: "2026-01-02 00:00:00",
        },
      ],
      "photo_wall.db/photo_entries": [
        {
          id: 1,
          user_id: 7,
          display_name: "n",
          blessing: "b",
          x_ratio: 0.5,
          y_ratio: 0.5,
          scale: 1,
          avatar_path: null,
          created_at: "2026-11-27 14:22:27",
        },
      ],
    },
  );
}

describe("ETL end to end", () => {
  it("writes every table, reconciles counts and balance sums, and is idempotent", async () => {
    const reader = readerWithData();
    const first = await runEtl(reader, db, { now: new Date("2026-12-07T00:00:00Z") });
    expect(first.ok).toBe(true);
    // 余额迁，流水不迁：新库只核对余额合计，流水表保持为空
    expect(await db.select().from(transactions)).toHaveLength(0);
    expect(first.sums.map((s) => s.name)).toEqual(["balances.balance"]);

    const balanceSum = first.sums[0]!;
    expect(balanceSum).toEqual({ name: "balances.balance", expected: 100, actual: 100, ok: true });

    const docRows = await db.select().from(documents);
    expect(docRows).toHaveLength(2);
    expect(docRows.find((doc) => doc.kind === "member")!.metadata).not.toHaveProperty(
      "history",
    );
    const chunkRows = await db.select().from(chunks);
    expect(chunkRows).toHaveLength(3);

    const turns = await db.select().from(memberTurns);
    expect(turns.map((turn) => [turn.userId, turn.role, turn.text])).toEqual([
      ["u1", "user", "hi"],
      ["u1", "assistant", "hello"],
    ]);

    const scope = await db.select().from(scopeInstructions);
    expect(scope).toHaveLength(1);
    expect(scope[0]!.content).toBe(THREAD_1532370046628794448);
    expect(scope[0]!.scopeId).toBe("1532370046628794448");

    const second = await runEtl(reader, db, { now: new Date("2026-12-07T00:00:00Z") });
    expect(second.ok).toBe(true);
    expect(await db.select().from(balances)).toHaveLength(2);
    expect(await db.select().from(documents)).toHaveLength(2);
  });

  it("supports --only without touching other tables", async () => {
    await runEtl(readerWithData(), db, { now: new Date("2026-12-07T00:00:00Z") });

    const onlyReader = new MemoryReader(
      {},
      {
        "chat.db/blackjack_daily_stats": [
          { stat_date: "2026-12-05", net_win_loss: -7 },
        ],
      },
    );
    const report = await runEtl(onlyReader, db, {
      only: ["games.blackjack_daily_stats"],
      now: new Date("2026-12-07T00:00:00Z"),
    });
    expect(report.ok).toBe(true);
    expect(report.tables.map((t) => t.table)).toEqual(["games.blackjack_daily_stats"]);
    expect((await db.select().from(blackjackDailyStats)).map((row) => row.netWinLoss)).toEqual([-7]);
    expect(await db.select().from(scopeInstructions)).toHaveLength(1);
    expect(await db.select().from(balances)).toHaveLength(2);

    await expect(
      runEtl(onlyReader, db, { only: ["nope.table"] }),
    ).rejects.toThrow("unknown table");
  });

  it("verifies balance drift is reported", async () => {
    await runEtl(readerWithData(), db, { now: new Date("2026-12-07T00:00:00Z") });
    await db
      .update(balances)
      .set({ balance: 999 })
      .where(eq(balances.userId, "u1"));
    const datasets = await buildDatasets(
      readerWithData(),
      { scopeInstructions: scopeInstructionSeed(new Date()) },
      new Date(),
    );
    const result = await verifyDatasets(db, datasets);
    expect(result.ok).toBe(false);
    expect(result.sums.find((s) => s.name === "balances.balance")?.ok).toBe(false);
  });
});
