import { afterEach, describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import {
  balances,
  closeTestDb,
  createTestDb,
  transactions,
  type Db,
} from "@bg/db";
import {
  claimRedEnvelope,
  RED_ENVELOPE_MAX_AMOUNT,
  RED_ENVELOPE_MIN_AMOUNT,
} from "./coins.ts";
import {
  createRedEnvelopeComponent,
  createSpringFestivalRedEnvelopeTool,
  type RedEnvelopePayload,
} from "./red-envelope.ts";
import { createFakeDiscord, makeInput, sequenceRandom } from "./test-helpers.ts";

let db: Db;

afterEach(async () => {
  if (db) await closeTestDb(db);
});

describe("spring_festival_red_envelope", () => {
  it("金额落在 500-1000 且写流水，同一天只能领一次", async () => {
    db = await createTestDb();
    const first = await claimRedEnvelope(
      db,
      "user-1",
      new Date("2026-02-17T03:00:00.000Z"),
      () => 0.5,
    );
    expect(first).toBe(750);

    const second = await claimRedEnvelope(
      db,
      "user-1",
      new Date("2026-02-17T15:00:00.000Z"),
      () => 0.9,
    );
    expect(second).toBeUndefined();

    const [balance] = await db
      .select({
        amount: balances.balance,
        lastDate: balances.lastRedEnvelopeDate,
      })
      .from(balances)
      .where(eq(balances.userId, "user-1"));
    expect(balance).toEqual({ amount: 750, lastDate: "2026-02-17" });

    const flows = await db
      .select({ amount: transactions.amount, reason: transactions.reason })
      .from(transactions)
      .where(eq(transactions.userId, "user-1"));
    expect(flows).toEqual([{ amount: 750, reason: "春节红包奖励" }]);

    const tomorrow = await claimRedEnvelope(
      db,
      "user-1",
      new Date("2026-02-18T03:00:00.000Z"),
      () => 0,
    );
    expect(tomorrow).toBe(RED_ENVELOPE_MIN_AMOUNT);
  });

  it("随机数极值时金额不超过红包范围", async () => {
    db = await createTestDb();
    const high = await claimRedEnvelope(
      db,
      "high",
      new Date("2026-02-17T03:00:00.000Z"),
      () => 0.9999999,
    );
    const low = await claimRedEnvelope(
      db,
      "low",
      new Date("2026-02-17T03:00:00.000Z"),
      () => 0,
    );
    expect(high).toBe(RED_ENVELOPE_MAX_AMOUNT);
    expect(low).toBe(RED_ENVELOPE_MIN_AMOUNT);
  });

  it("工具只给当前用户发 DM，并带上可领取按钮", async () => {
    db = await createTestDb();
    const discord = createFakeDiscord();
    const tool = createSpringFestivalRedEnvelopeTool({ db, discord })(
      makeInput({ author: { id: "user-1", displayName: "小明" } }),
    );
    const result = await tool.execute("call-1", {
      blessing_text: "新年快乐",
    });

    expect(result.details).toMatchObject({ success: true, user_id: "user-1" });
    expect(discord.sentDms).toHaveLength(1);
    // payload 由 redEnvelopeMessage 构造，测试按这个边界契约读取。
    const payload = discord.sentDms[0]?.payload as RedEnvelopePayload;
    expect(payload.components[0]?.components[0]?.custom_id).toStartWith(
      "red_envelope:claim:user-1",
    );
  });


  it("红包主人点击后加钱并写流水，再点提示已领取", async () => {
    db = await createTestDb();
    const replies: unknown[] = [];
    const updates: unknown[] = [];
    const component = createRedEnvelopeComponent({
      db,
      now: () => new Date("2026-02-17T03:00:00.000Z"),
      random: () => 0.5,
    });
    const customId = "red_envelope:claim:user-1";
    const interaction = {
      isButton: () => true,
      customId,
      user: { id: "user-1" },
      message: { embeds: [{ fields: [{ name: "祝福", value: "||新年快乐||" }] }] },
      async reply(options: unknown) {
        replies.push(options);
      },
      async update(options: unknown) {
        updates.push(options);
      },
    };

    await component.execute(interaction);
    const [balance] = await db
      .select({ amount: balances.balance })
      .from(balances)
      .where(eq(balances.userId, "user-1"));
    expect(balance?.amount).toBe(750);
    expect(updates).toHaveLength(1);
    expect(JSON.stringify(updates[0])).toContain("> 新年快乐");

    await component.execute(interaction);
    expect(replies.at(-1)).toEqual({
      content: "你今天已经领取过红包了，明天再来吧！",
      ephemeral: true,
    });
    const flows = await db
      .select({ amount: transactions.amount })
      .from(transactions)
      .where(eq(transactions.userId, "user-1"));
    expect(flows).toEqual([{ amount: 750 }]);
  });

  it("领取按钮只能让红包主人领取", async () => {
    db = await createTestDb();
    const replies: unknown[] = [];
    const component = createRedEnvelopeComponent({
      db,
      now: () => new Date("2026-02-17T03:00:00.000Z"),
      random: () => 0.5,
    });
    const customId = "red_envelope:claim:user-1";

    await component.execute({
      isButton: () => true,
      customId,
      user: { id: "user-2" },
      async reply(options: unknown) {
        replies.push(options);
      },
      async update() {},
    });
    expect(replies).toEqual([{ content: "这不是你的红包哦～", ephemeral: true }]);
    expect(
      await db.select({ id: balances.userId }).from(balances),
    ).toHaveLength(0);
  });
});

// 让 sequenceRandom 的类型检查保持使用（其他测试文件也会用）。
void sequenceRandom;
