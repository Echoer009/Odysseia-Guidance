import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { Db } from "@bg/db";
import {
  affection,
  balances,
  blackjackDailyStats,
  closeTestDb,
  configOverrides,
  createTestDb,
  dailyStats,
  dailyWarningStats,
  documents,
  loans,
  memoryNotes,
  memberTurns,
  shopItems,
  threadSettings,
  transactions,
  workEvents,
  workStatus,
} from "@bg/db";
import { UserError } from "@bg/core";
import { createEconomy } from "./service.ts";

let db: Db;

beforeEach(async () => {
  db = await createTestDb();
});

afterEach(async () => {
  await closeTestDb(db);
});

const NOW = new Date("2026-12-08T04:00:00Z"); // 北京时间 2026-12-08 12:00
const TODAY = "2026-12-08";

type NewItem = typeof shopItems.$inferInsert;
type NewEvent = typeof workEvents.$inferInsert;

function service(random: () => number = () => 0) {
  return createEconomy({
    db,
    identity: { botName: "小类", currencyName: "类脑币" },
    random,
  });
}

function seq(...values: number[]): () => number {
  let index = 0;
  return () => values[index++] ?? 0;
}

async function seedBalance(userId: string, amount: number): Promise<void> {
  await db.insert(balances).values({ userId, balance: amount });
}

async function addItem(values: NewItem) {
  const [row] = await db.insert(shopItems).values(values).returning();
  return row!;
}

async function addEvent(values: NewEvent) {
  const [row] = await db.insert(workEvents).values(values).returning();
  return row!;
}

async function txRows(userId: string) {
  return db
    .select()
    .from(transactions)
    .where(eq(transactions.userId, userId))
    .orderBy(transactions.id);
}

describe("商店", () => {
  test("只列出上架商品并按价格排序，分类计数也只算上架", async () => {
    await addItem({ name: "免费", price: 0, category: "a" });
    await addItem({ name: "很贵", price: 50, category: "a" });
    await addItem({ name: "下架", price: 1, category: "a", available: false });
    await addItem({ name: "另一类", price: 10, category: "b" });

    const economy = service();
    expect((await economy.shop.items("a")).map((item) => item.name)).toEqual([
      "免费",
      "很贵",
    ]);
    expect(await economy.shop.categories()).toEqual([
      { name: "a", count: 2 },
      { name: "b", count: 1 },
    ]);
    expect((await economy.shop.item(3))?.name).toBe("下架");
    expect(await economy.shop.item(999)).toBeUndefined();
  });

  test("不存在、已下架、余额不足都不写流水和余额", async () => {
    const available = await addItem({ name: "普通", price: 20, category: "a" });
    const disabled = await addItem({
      name: "下架",
      price: 1,
      category: "a",
      available: false,
    });
    await seedBalance("u1", 10);
    const economy = service();

    await expect(economy.shop.purchase("u1", 999, NOW)).rejects.toThrow(
      UserError,
    );
    await expect(
      economy.shop.purchase("u1", disabled.id, NOW),
    ).rejects.toThrow(UserError);
    await expect(
      economy.shop.purchase("u1", available.id, NOW),
    ).rejects.toThrow(/余额不足/);

    expect(await economy.balance("u1")).toBe(10);
    expect(await txRows("u1")).toHaveLength(0);
  });

  test("普通商品扣款并写一条流水，食物图作为 imageUrl", async () => {
    const item = await addItem({
      name: "贴纸",
      price: 30,
      category: "给类脑娘买点礼物!",
      cgUrl: ["https://example.com/a.png"],
    });
    await seedBalance("u1", 100);
    const economy = service();

    const outcome = await economy.shop.purchase("u1", item.id, NOW);
    expect(outcome).toMatchObject({
      kind: "done",
      balance: 70,
      imageUrl: "https://example.com/a.png",
    });
    if (outcome.kind === "done") {
      expect(outcome.message).toContain("购买成功");
    }
    const [tx] = await txRows("u1");
    expect(tx).toMatchObject({
      amount: -30,
      reason: "购买 1x 贴纸",
    });
  });

  test("并发购买只会扣到余额允许的次数", async () => {
    const item = await addItem({ name: "门票", price: 60, category: "a" });
    await seedBalance("u1", 100);
    const economy = service();

    const results = await Promise.allSettled([
      economy.shop.purchase("u1", item.id, NOW),
      economy.shop.purchase("u1", item.id, NOW),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(
      1,
    );
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected?.status === "rejected" && rejected.reason).toBeInstanceOf(
      UserError,
    );
    expect(await economy.balance("u1")).toBe(40);
    expect(await txRows("u1")).toHaveLength(1);
  });
});

describe("商品效果", () => {
  test("食物加好感度并记录当天已送礼，同一天再买失败且不重复扣款", async () => {
    const food = await addItem({
      name: "曲奇饼干",
      price: 10,
      category: "给类脑娘买点好吃的!",
    });
    await seedBalance("u1", 100);
    const economy = service();

    const first = await economy.shop.purchase("u1", food.id, NOW);
    expect(first).toMatchObject({ kind: "done", balance: 90 });
    const [affectionRow] = await db
      .select()
      .from(affection)
      .where(eq(affection.userId, "u1"));
    expect(affectionRow).toMatchObject({
      points: 1,
      lastGiftDate: TODAY,
      lastInteractionDate: TODAY,
    });

    await expect(
      economy.shop.purchase("u1", food.id, NOW),
    ).rejects.toThrow(/今天已经送过礼物/);
    expect(await economy.balance("u1")).toBe(90);
    expect((await txRows("u1")).length).toBe(1);
    const [still] = await db
      .select()
      .from(affection)
      .where(eq(affection.userId, "u1"));
    expect(still!.points).toBe(1);
  });

  test("礼物类不加好感度，target=ai 的礼物加好感度", async () => {
    const gift = await addItem({
      name: "围巾",
      price: 90,
      category: "给类脑娘买点礼物!",
    });
    const aiGift = await addItem({
      name: "电子花",
      price: 90,
      category: "物品-贡献",
      target: "ai",
    });
    await seedBalance("u1", 500);
    const economy = service();

    await economy.shop.purchase("u1", gift.id, NOW);
    expect(await db.select().from(affection)).toHaveLength(0);

    await economy.shop.purchase("u1", aiGift.id, NOW);
    const [row] = await db.select().from(affection);
    expect(row).toMatchObject({ points: 9, lastGiftDate: TODAY });
  });

  test("向日葵/告示牌/通行许可写 users.thread_settings", async () => {
    const wither = await addItem({
      name: "枯萎向日葵",
      price: 10,
      category: "物品-给自己",
      effectId: "disable_thread_commentor",
    });
    const revive = await addItem({
      name: "魔法向日葵",
      price: 10,
      category: "物品-给自己",
      effectId: "enable_thread_commentor",
    });
    const block = await addItem({
      name: "告示牌",
      price: 10,
      category: "物品-给自己",
      effectId: "block_thread_replies",
    });
    const pass = await addItem({
      name: "通行许可",
      price: 10,
      category: "物品-给自己",
      effectId: "enable_thread_replies",
    });
    await seedBalance("u1", 200);
    await db.insert(threadSettings).values({
      userId: "u1",
      blocksThreadReplies: true,
      cooldownSeconds: 99,
      cooldownDuration: 30,
      cooldownLimit: 1,
      warmupEnabled: true,
    });
    const economy = service();

    await economy.shop.purchase("u1", wither.id, NOW);
    let [row] = await db
      .select()
      .from(threadSettings)
      .where(eq(threadSettings.userId, "u1"));
    expect(row!.warmupEnabled).toBe(false);

    await economy.shop.purchase("u1", revive.id, NOW);
    [row] = await db
      .select()
      .from(threadSettings)
      .where(eq(threadSettings.userId, "u1"));
    expect(row!.warmupEnabled).toBe(true);

    await economy.shop.purchase("u1", block.id, NOW);
    [row] = await db
      .select()
      .from(threadSettings)
      .where(eq(threadSettings.userId, "u1"));
    expect(row!.blocksThreadReplies).toBe(true);

    const outcome = await economy.shop.purchase("u1", pass.id, NOW);
    expect(outcome.kind).toBe("thread_cooldown");
    if (outcome.kind === "thread_cooldown") {
      expect(outcome.message).toContain("60秒2次");
    }
    [row] = await db
      .select()
      .from(threadSettings)
      .where(eq(threadSettings.userId, "u1"));
    expect(row).toMatchObject({
      blocksThreadReplies: false,
      cooldownSeconds: null,
      cooldownDuration: 60,
      cooldownLimit: 2,
    });
  });

  test("记忆消除器清空个人印象与未成块对话，但保留对话块和笔记", async () => {
    await addItem({
      name: "黑衣人的记忆消除器",
      price: 10,
      category: "物品-给自己",
      effectId: "clear_personal_memory",
    });
    await seedBalance("u1", 100);
    await db.insert(documents).values({
      kind: "member",
      externalId: "m1",
      authorId: "u1",
      content: "档案",
      metadata: { personalSummary: "很熟", messageCount: 5 },
    });
    await db.insert(memberTurns).values([
      { userId: "u1", role: "user", text: "a" },
      { userId: "u1", role: "assistant", text: "b" },
    ]);
    await db.insert(memoryNotes).values({
      userId: "u1",
      category: "emotion",
      content: "开心",
    });
    const economy = service();

    const outcome = await economy.shop.purchase("u1", 1, NOW);
    expect(outcome.kind).toBe("done");
    const [doc] = await db.select().from(documents);
    expect(doc!.metadata).toMatchObject({
      personalSummary: null,
      messageCount: 0,
    });
    expect(await db.select().from(memberTurns)).toHaveLength(0);
    expect(await db.select().from(memoryNotes)).toHaveLength(1);
    expect(await economy.balance("u1")).toBe(90);
  });

  test("午后闲谈按类别整理记忆笔记", async () => {
    await addItem({
      name: "午后闲谈",
      price: 50,
      category: "物品-给自己",
      effectId: "view_personal_memory",
    });
    await seedBalance("u1", 100);
    await db.insert(memoryNotes).values([
      { userId: "u1", category: "preference", content: "喜欢猫" },
      { userId: "u1", category: "emotion", content: "今天很开心" },
    ]);
    const economy = service();

    const outcome = await economy.shop.purchase("u1", 1, NOW);
    expect(outcome.kind).toBe("notes");
    if (outcome.kind === "notes") {
      expect(outcome.message).toContain("午后闲谈");
      expect(outcome.notes).toContain("[情感]");
      expect(outcome.notes).toContain("今天很开心");
      expect(outcome.notes).toContain("[偏好]");
      expect(outcome.notes.indexOf("[情感]")).toBeLessThan(
        outcome.notes.indexOf("[偏好]"),
      );
    }

    await db.delete(memoryNotes);
    const empty = await economy.shop.purchase("u1", 1, NOW);
    expect(empty.kind === "notes" && empty.notes).toBe("目前还没有记忆笔记。");
  });

  test("填表类商品只预检余额，不扣款不写流水", async () => {
    const profile = await addItem({
      name: "名片",
      price: 100,
      category: "物品-给自己",
      effectId: "unlock_personal_memory",
    });
    const worldBook = await addItem({
      name: "知识纸条",
      price: 0,
      category: "物品-贡献",
      effectId: "contribute_to_world_book",
    });
    const sellBody = await addItem({
      name: "拉皮条",
      price: 0,
      category: "物品-贡献",
      effectId: "submit_sell_body_event",
    });
    await seedBalance("u1", 100);
    const economy = service();

    expect(await economy.shop.purchase("u1", profile.id, NOW)).toEqual({
      kind: "form",
      form: "profile",
      price: 100,
    });
    expect(await economy.shop.purchase("u1", worldBook.id, NOW)).toEqual({
      kind: "form",
      form: "world_book",
      price: 0,
    });
    expect(await economy.shop.purchase("u1", sellBody.id, NOW)).toEqual({
      kind: "form",
      form: "sell_body_event",
      price: 0,
    });
    expect(await economy.balance("u1")).toBe(100);
    expect(await txRows("u1")).toHaveLength(0);

    await db.delete(balances);
    await expect(
      economy.shop.purchase("u1", profile.id, NOW),
    ).rejects.toThrow(/余额不足/);
  });

  test("记忆消除器凭证 30 分钟内本人有效且只认消除器流水", async () => {
    const eraser = await addItem({
      name: "黑衣人的记忆消除器",
      price: 200,
      category: "物品-给自己",
      effectId: "manage_conversation_blocks",
    });
    const snack = await addItem({
      name: "棒棒糖",
      price: 5,
      category: "物品-给自己",
    });
    await seedBalance("u1", 300);
    const economy = service();

    const outcome = await economy.shop.purchase("u1", eraser.id, NOW);
    expect(outcome.kind).toBe("memory_pass");
    const transactionId = outcome.kind === "memory_pass" ? outcome.transactionId : 0;
    expect(outcome).toMatchObject({ kind: "memory_pass", balance: 100 });

    expect(
      await economy.memoryPass.valid(
        "u1",
        transactionId,
        new Date(NOW.getTime() + 29 * 60_000),
      ),
    ).toBe(true);
    expect(await economy.memoryPass.valid("u2", transactionId, NOW)).toBe(false);
    expect(
      await economy.memoryPass.valid(
        "u1",
        transactionId,
        new Date(NOW.getTime() + 31 * 60_000),
      ),
    ).toBe(false);
    expect(
      await economy.memoryPass.valid(
        "u1",
        transactionId,
        new Date(NOW.getTime() - 60_000),
      ),
    ).toBe(false);

    await economy.shop.purchase("u1", snack.id, NOW);
    const snackTx = (await txRows("u1")).at(-1)!;
    expect(await economy.memoryPass.valid("u1", snackTx!.id, NOW)).toBe(false);
  });
});

describe("借贷", () => {
  test("借款上限、已有贷款和还款余额不足", async () => {
    const economy = service();
    await expect(economy.loans.borrow("u1", 1001, NOW)).rejects.toThrow(
      /最多只能借 1000/,
    );
    await expect(economy.loans.borrow("u1", 0, NOW)).rejects.toThrow(/正数/);
    expect(await economy.loans.current("u1")).toBeUndefined();

    expect(await economy.loans.borrow("u1", 1000, NOW)).toBe(1000);
    expect(await economy.loans.current("u1")).toEqual({ amount: 1000 });
    await expect(economy.loans.borrow("u1", 1, NOW)).rejects.toThrow(
      /尚未还清/,
    );

    expect(await economy.loans.repay("u1", NOW)).toBe(0);
    const [loan] = await db.select().from(loans).where(eq(loans.userId, "u1"));
    expect(loan!.status).toBe("paid");
    expect(loan!.paidAt).not.toBeNull();
    await expect(economy.loans.repay("u1", NOW)).rejects.toThrow(
      /没有需要偿还/,
    );

    expect((await txRows("u1")).map((tx) => tx.amount)).toEqual([1000, -1000]);
  });

  test("余额不足以还款时不动贷款和余额", async () => {
    const economy = service();
    await economy.loans.borrow("u2", 500, NOW);
    await db
      .update(balances)
      .set({ balance: 100 })
      .where(eq(balances.userId, "u2"));

    await expect(economy.loans.repay("u2", NOW)).rejects.toThrow(/余额不足/);
    expect(await economy.balance("u2")).toBe(100);
    const [loan] = await db.select().from(loans).where(eq(loans.userId, "u2"));
    expect(loan!.status).toBe("active");
  });
});

describe("打工与卖屁股", () => {
  async function workEvent(): Promise<number> {
    const event = await addEvent({
      eventType: "work",
      name: "搬砖",
      description: "在工地搬砖",
      rewardRangeMin: 100,
      rewardRangeMax: 100,
      goodEventDescription: "老板很满意",
      goodEventModifier: 2,
      badEventDescription: "砸到脚了",
      badEventModifier: 0.5,
    });
    return event.id;
  }

  test("冷却和每日次数拦截，且不写任何状态", async () => {
    await workEvent();
    await db.insert(workStatus).values({
      userId: "u1",
      workCountToday: 1,
      lastCountDate: TODAY,
      lastWorkTimestamp: new Date(NOW.getTime() - 3600_000),
    });
    const economy = service();

    await expect(economy.work.work("u1", NOW, false)).rejects.toThrow(
      /正在休息/,
    );
    let [row] = await db
      .select()
      .from(workStatus)
      .where(eq(workStatus.userId, "u1"));
    expect(row!.workCountToday).toBe(1);
    expect(await economy.balance("u1")).toBe(0);

    await db
      .update(workStatus)
      .set({ workCountToday: 3, lastWorkTimestamp: null })
      .where(eq(workStatus.userId, "u1"));
    await expect(economy.work.work("u1", NOW, false)).rejects.toThrow(
      /已经工作了 \*\*3\*\* 次/,
    );
    [row] = await db
      .select()
      .from(workStatus)
      .where(eq(workStatus.userId, "u1"));
    expect(row!.workCountToday).toBe(3);
  });

  test("正常打工发放奖励、更新次数和连续天数", async () => {
    await workEvent();
    const economy = service(seq(0, 0, 0.1));

    const result = await economy.work.work("u1", NOW, false);
    expect(result).toMatchObject({ title: "你开始了 **搬砖** 的工作。", delta: 200, balance: 200 });
    expect(result.text).toContain("老板很满意");
    expect(result.text).toContain("连续打工 **1** 天");

    const [row] = await db
      .select()
      .from(workStatus)
      .where(eq(workStatus.userId, "u1"));
    expect(row).toMatchObject({
      workCountToday: 1,
      consecutiveWorkDays: 1,
      lastStreakDate: TODAY,
      lastCountDate: TODAY,
    });
    const [tx] = await txRows("u1");
    expect(tx).toMatchObject({ amount: 200, reason: "打工奖励" });
  });

  test("连续三天全勤时额外奖励并重置连续天数", async () => {
    await workEvent();
    await db.insert(workStatus).values({
      userId: "u1",
      workCountToday: 0,
      lastCountDate: TODAY,
      consecutiveWorkDays: 2,
      lastStreakDate: "2026-12-07",
    });
    const economy = service(seq(0, 0, 0.5));

    const result = await economy.work.work("u1", NOW, false);
    expect(result.delta).toBe(200);
    expect(result.text).toContain("全勤奖励");
    const [row] = await db
      .select()
      .from(workStatus)
      .where(eq(workStatus.userId, "u1"));
    expect(row).toMatchObject({
      consecutiveWorkDays: 0,
      lastStreakDate: TODAY,
    });
  });

  test("开发者跳过冷却和每日次数", async () => {
    await workEvent();
    await db.insert(workStatus).values({
      userId: "u1",
      workCountToday: 3,
      lastCountDate: TODAY,
      lastWorkTimestamp: NOW,
    });
    const economy = service(seq(0, 0, 0.5));

    await economy.work.work("u1", NOW, true);
    const [row] = await db
      .select()
      .from(workStatus)
      .where(eq(workStatus.userId, "u1"));
    expect(row!.workCountToday).toBe(4);
  });

  test("跨天后每日次数重置", async () => {
    await workEvent();
    await db.insert(workStatus).values({
      userId: "u1",
      workCountToday: 3,
      lastCountDate: "2026-12-07",
    });
    const economy = service(seq(0, 0, 0.5));

    await economy.work.work("u1", NOW, false);
    const [row] = await db
      .select()
      .from(workStatus)
      .where(eq(workStatus.userId, "u1"));
    expect(row!.workCountToday).toBe(1);
    expect(row!.lastCountDate).toBe(TODAY);
  });

  test("status 返回剩余次数和可再次打工时间，开发者无限", async () => {
    await db.insert(workStatus).values({
      userId: "u1",
      workCountToday: 1,
      sellBodyCountToday: 3,
      lastCountDate: TODAY,
      lastWorkTimestamp: new Date(NOW.getTime() - 30 * 60_000),
      lastSellBodyTimestamp: new Date(NOW.getTime() - 2 * 3600_000),
      totalSellBodyCount: 3,
    });
    const economy = service();

    const status = await economy.work.status("u1", NOW, false);
    expect(status.work.left).toBe(2);
    expect(status.work.readyAt).toEqual(
      new Date(NOW.getTime() + 90 * 60_000),
    );
    expect(status.sellBody.left).toBe(0);
    expect(status.sellBody.readyAt).toBeUndefined();

    const developer = await economy.work.status("u1", NOW, true);
    expect(developer.work.left).toBe(Number.POSITIVE_INFINITY);
    expect(developer.work.readyAt).toBeUndefined();
  });

  test("卖屁股负收益最多扣到 0，并照常记录次数", async () => {
    await addEvent({
      eventType: "sell_body",
      name: "游戏陪玩",
      description: "陪老板打游戏",
      rewardRangeMin: 300,
      rewardRangeMax: 300,
      badEventDescription: "网络卡顿，老板生气了",
      badEventModifier: -1,
    });
    await seedBalance("u1", 100);
    const economy = service(seq(0, 0, 0.3));

    const result = await economy.work.sellBody("u1", NOW, false);
    expect(result).toMatchObject({ delta: -100, balance: 0 });
    expect(result.text).toContain("网络卡顿");
    const [row] = await db
      .select()
      .from(workStatus)
      .where(eq(workStatus.userId, "u1"));
    expect(row).toMatchObject({
      sellBodyCountToday: 1,
      totalSellBodyCount: 1,
      lastCountDate: TODAY,
    });
    const [tx] = await txRows("u1");
    expect(tx).toMatchObject({ amount: -100, reason: "卖屁股亏损" });
  });

  test("卖屁股冷却和开发者豁免", async () => {
    await addEvent({
      eventType: "sell_body",
      name: "陪玩",
      description: "陪玩",
      rewardRangeMin: 100,
      rewardRangeMax: 100,
    });
    await db.insert(workStatus).values({
      userId: "u1",
      sellBodyCountToday: 1,
      lastCountDate: TODAY,
      lastSellBodyTimestamp: new Date(NOW.getTime() - 30 * 60_000),
    });
    const economy = service(seq(0, 0, 0.5));

    await expect(economy.work.sellBody("u1", NOW, false)).rejects.toThrow(
      /后再卖吧/,
    );

    await db
      .update(workStatus)
      .set({
        sellBodyCountToday: 3,
        lastSellBodyTimestamp: new Date(NOW.getTime() - 60_000),
      })
      .where(eq(workStatus.userId, "u1"));
    await economy.work.sellBody("u1", NOW, true);
    const [row] = await db
      .select()
      .from(workStatus)
      .where(eq(workStatus.userId, "u1"));
    expect(row!.sellBodyCountToday).toBe(4);
  });
});

describe("排行榜与日报", () => {
  test("类脑币榜与卖屁股榜按值倒序且过滤 0", async () => {
    await db.insert(balances).values([
      { userId: "a", balance: 100 },
      { userId: "b", balance: 300 },
      { userId: "c", balance: 0 },
      { userId: "d", balance: -10 },
    ]);
    await db.insert(workStatus).values([
      { userId: "a", totalSellBodyCount: 2 },
      { userId: "b", totalSellBodyCount: 5 },
      { userId: "c", totalSellBodyCount: 0 },
    ]);
    const economy = service();

    expect(await economy.leaderboard.coins(10)).toEqual([
      { userId: "b", value: 300 },
      { userId: "a", value: 100 },
    ]);
    expect(await economy.leaderboard.sellBody(10)).toEqual([
      { userId: "b", value: 5 },
      { userId: "a", value: 2 },
    ]);
    expect(await economy.leaderboard.coins(1)).toEqual([
      { userId: "b", value: 300 },
    ]);
  });

  test("日报按北京日期汇总 9 项，回复数无数据源返回 undefined", async () => {
    // 北京时间 2026-12-08 00:30
    const now = new Date("2026-12-07T16:30:00Z");
    await db.insert(workStatus).values([
      {
        userId: "a",
        workCountToday: 2,
        sellBodyCountToday: 1,
        lastCountDate: "2026-12-08",
      },
      {
        userId: "b",
        workCountToday: 3,
        sellBodyCountToday: 4,
        lastCountDate: "2026-12-08",
      },
      {
        userId: "c",
        workCountToday: 9,
        sellBodyCountToday: 9,
        lastCountDate: "2026-12-07",
      },
    ]);
    await db.insert(dailyStats).values({
      statDate: "2026-12-08",
      confessionCount: 7,
      feedingCount: 2,
      tarotReadingCount: 25,
      forumSearchCount: 50,
    });
    await db.insert(dailyWarningStats).values({
      statDate: "2026-12-08",
      issueUserWarningCount: 3,
    });
    await db
      .insert(blackjackDailyStats)
      .values({ statDate: "2026-12-08", netWinLoss: 1500 });
    const economy = service();

    const report = await economy.daily.report(now);
    expect(report.date).toBe("2026-12-08");
    expect(report.items).toHaveLength(9);
    const byName = new Map(report.items.map((item) => [item.name, item]));
    expect(byName.get("今日回复统计")!.value).toBeUndefined();
    expect(byName.get("社区活跃度")!.value).toBe(5);
    expect(byName.get("社区活跃度")!.text).toContain("一共打工了 **5** 次");
    expect(byName.get("今日特色")!.value).toBe(5);
    expect(byName.get("赌场风云")!.value).toBe(1500);
    expect(byName.get("赌场风云")!.text).toContain("赢麻了");
    expect(byName.get("小类出动")!.value).toBe(3);
    expect(byName.get("忏悔室")!.value).toBe(7);
    expect(byName.get("投喂记录")!.value).toBe(2);
    expect(byName.get("星辰指引")!.value).toBe(25);
    expect(byName.get("资源检索")!.value).toBe(50);
  });

  test("日报在没有数据时全部为 0（回复项除外）", async () => {
    const economy = service();
    const report = await economy.daily.report(NOW);
    const values = report.items.map((item) => item.value);
    expect(values[0]).toBeUndefined();
    expect(values.slice(1)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });
});

describe("流水与管理员", () => {
  test("流水分页按时间倒序并返回总数", async () => {
    const base = new Date("2026-12-01T00:00:00Z");
    await db.insert(transactions).values([
      { userId: "u1", amount: 10, reason: "第一", timestamp: base },
      {
        userId: "u1",
        amount: 20,
        reason: "第二",
        timestamp: new Date(base.getTime() + 1000),
      },
      {
        userId: "u1",
        amount: 30,
        reason: "第三",
        timestamp: new Date(base.getTime() + 2000),
      },
      { userId: "u2", amount: 99, reason: "别人的", timestamp: base },
    ]);
    const economy = service();

    const first = await economy.transactions.page("u1", 1, 2);
    expect(first.total).toBe(3);
    expect(first.items.map((item) => item.reason)).toEqual(["第三", "第二"]);
    expect(first.items[0]!.at).toEqual(new Date(base.getTime() + 2000));

    const second = await economy.transactions.page("u1", 2, 2);
    expect(second.total).toBe(3);
    expect(second.items.map((item) => item.reason)).toEqual(["第一"]);
  });

  test("管理员改余额写差额流水，负数或非整数拒绝", async () => {
    await seedBalance("u1", 100);
    const economy = service();

    expect(await economy.admin.setBalance("admin", "u1", 150, NOW)).toBe(150);
    let rows = await txRows("u1");
    expect(rows.at(-1)).toMatchObject({
      amount: 50,
      reason: "管理员 admin 修改",
    });

    expect(await economy.admin.setBalance("admin", "u1", 30, NOW)).toBe(30);
    rows = await txRows("u1");
    expect(rows.at(-1)).toMatchObject({
      amount: -120,
      reason: "管理员 admin 修改",
    });

    expect(await economy.admin.setBalance("admin", "u1", 30, NOW)).toBe(30);
    expect(await txRows("u1")).toHaveLength(2);

    await expect(
      economy.admin.setBalance("admin", "u1", -1, NOW),
    ).rejects.toThrow(/不能为负数/);
    await expect(
      economy.admin.setBalance("admin", "u1", 1.5, NOW),
    ).rejects.toThrow(/纯数字/);

    expect(await economy.admin.setBalance("admin", "fresh", 10, NOW)).toBe(10);
    expect(await economy.balance("fresh")).toBe(10);
  });

  test("charge 扣款不足报错，refund 写正向流水", async () => {
    await seedBalance("u1", 100);
    const economy = service();

    expect(await economy.charge("u1", 40, "投稿扣款", NOW)).toBe(60);
    await expect(economy.charge("u1", 100, "投稿扣款", NOW)).rejects.toThrow(
      /余额不足/,
    );
    expect(await economy.balance("u1")).toBe(60);
    expect(await economy.refund("u1", 10, "自动退款", NOW)).toBe(70);
    expect((await txRows("u1")).map((tx) => [tx.amount, tx.reason])).toEqual([
      [-40, "投稿扣款"],
      [10, "自动退款"],
    ]);
  });
});

describe("帖子冷却设置", () => {
  test("读写冷却设置，null 清空，未提供的字段保持原值", async () => {
    const economy = service();
    expect(await economy.threadCooldown.get("u1")).toEqual({
      seconds: null,
      duration: null,
      limit: null,
    });

    await economy.threadCooldown.set("u1", {
      seconds: 0,
      duration: 60,
      limit: 2,
    }, new Date());
    expect(await economy.threadCooldown.get("u1")).toEqual({
      seconds: 0,
      duration: 60,
      limit: 2,
    });

    await economy.threadCooldown.set("u1", { seconds: null }, new Date());
    expect(await economy.threadCooldown.get("u1")).toEqual({
      seconds: null,
      duration: 60,
      limit: 2,
    });
  });

  test("拒绝负数和非整数", async () => {
    const economy = service();
    await expect(
      economy.threadCooldown.set("u1", { duration: -1 }, new Date()),
    ).rejects.toThrow(/非负整数/);
    await expect(
      economy.threadCooldown.set("u1", { limit: 1.5 }, new Date()),
    ).rejects.toThrow(/非负整数/);
    expect(await economy.threadCooldown.get("u1")).toEqual({
      seconds: null,
      duration: null,
      limit: null,
    });
  });
});

describe("发言与发帖奖励", () => {
  test("同一北京日只发一次，跨过北京零点再发一次", async () => {
    const economy = service();

    expect(await economy.rewards.dailyMessage("u1", NOW)).toBe(true);
    expect(
      await economy.rewards.dailyMessage(
        "u1",
        new Date("2026-12-08T15:59:59Z"), // 北京时间 23:59:59
      ),
    ).toBe(false);
    expect(await economy.balance("u1")).toBe(50);
    expect((await txRows("u1")).map((tx) => [tx.amount, tx.reason])).toEqual([
      [50, "每日首次与AI对话奖励"],
    ]);

    expect(
      await economy.rewards.dailyMessage(
        "u1",
        new Date("2026-12-08T16:00:00Z"), // 北京时间次日 00:00
      ),
    ).toBe(true);
    expect(await economy.balance("u1")).toBe(100);
    expect((await txRows("u1")).map((tx) => tx.amount)).toEqual([50, 50]);
    const [row] = await db
      .select()
      .from(balances)
      .where(eq(balances.userId, "u1"));
    expect(row!.lastDailyMessageDate).toBe("2026-12-09");
  });

  test("并发发言只有一条发奖成功", async () => {
    const economy = service();

    const results = await Promise.all([
      economy.rewards.dailyMessage("u1", NOW),
      economy.rewards.dailyMessage("u1", NOW),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await economy.balance("u1")).toBe(50);
    expect(await txRows("u1")).toHaveLength(1);
  });

  test("配置覆盖两个奖励金额", async () => {
    await db.insert(configOverrides).values({
      key: "economy.coin.config",
      value: { DAILY_FIRST_CHAT_REWARD: 7, FORUM_POST_REWARD: 9 },
    });
    const economy = service();

    expect(await economy.rewards.dailyMessage("u1", NOW)).toBe(true);
    expect(await economy.rewards.forumPost("u1", "公告", NOW)).toBe(16);
    expect((await txRows("u1")).map((tx) => [tx.amount, tx.reason])).toEqual([
      [7, "每日首次与AI对话奖励"],
      [9, "在频道 公告 发布新帖"],
    ]);
  });

  test("覆盖只含部分字段时其余回落旧常量", async () => {
    await db.insert(configOverrides).values({
      key: "economy.coin.config",
      value: { FORUM_POST_REWARD: 9 },
    });
    const economy = service();

    expect(await economy.rewards.dailyMessage("u1", NOW)).toBe(true);
    expect(await economy.balance("u1")).toBe(50);
    expect(await economy.rewards.forumPost("u1", "公告", NOW)).toBe(59);
  });
});


