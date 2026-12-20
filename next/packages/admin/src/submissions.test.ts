import { afterEach, describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import { UserError } from "@bg/core";
import {
  balances,
  chunks,
  closeTestDb,
  createTestDb,
  documents,
  pendingSubmissions,
  transactions,
  type Db,
} from "@bg/db";
import type { SubmissionEconomy } from "./economy.ts";
import { createSubmissions } from "./submissions.ts";

let db: Db;

afterEach(async () => {
  await closeTestDb(db);
});

const vector = Array.from({ length: 1024 }, (_, index) => (index === 0 ? 1 : 0));
const embedder = { embed: async (texts: string[]) => texts.map(() => vector) };

function testEconomy(): SubmissionEconomy {
  return {
    async charge(userId, amount, reason, now) {
      await db.transaction(async (tx) => {
        const [row] = await tx
          .select({ balance: balances.balance })
          .from(balances)
          .where(eq(balances.userId, userId))
          .limit(1)
          .for("update");
        if (!row || row.balance < amount) throw new UserError("余额不足。");
        await tx
          .update(balances)
          .set({ balance: row.balance - amount, updatedAt: now })
          .where(eq(balances.userId, userId));
        await tx.insert(transactions).values({
          userId,
          amount: -amount,
          reason,
          timestamp: now,
        });
      });
    },
    async refund(userId, amount, reason, now) {
      await db.transaction(async (tx) => {
        const [row] = await tx
          .select({ balance: balances.balance })
          .from(balances)
          .where(eq(balances.userId, userId))
          .limit(1)
          .for("update");
        if (row) {
          await tx
            .update(balances)
            .set({ balance: row.balance + amount, updatedAt: now })
            .where(eq(balances.userId, userId));
        } else {
          await tx
            .insert(balances)
            .values({ userId, balance: amount, updatedAt: now });
        }
        await tx.insert(transactions).values({
          userId,
          amount,
          reason,
          timestamp: now,
        });
      });
    },
  };
}

/** 让直接插入 pending 的调用失败，用来验证自动退款。 */
function failingInsertDb(target: Db): Db {
  return new Proxy(target, {
    get(object, property, receiver) {
      if (property === "insert") {
        return () => {
          throw new Error("insert failed");
        };
      }
      const value = Reflect.get(object, property, receiver);
      return typeof value === "function" ? value.bind(object) : value;
    },
  }) as Db;
}

async function balanceOf(userId: string): Promise<number> {
  const rows = await db
    .select({ balance: balances.balance })
    .from(balances)
    .where(eq(balances.userId, userId))
    .limit(1);
  return rows[0]?.balance ?? 0;
}

describe("createSubmissions.profile", () => {
  it("扣款并创建待审核名片", async () => {
    db = await createTestDb();
    await db.insert(balances).values({ userId: "u1", balance: 500 });
    const service = createSubmissions({ db, embedder, economy: testEconomy() });
    const now = new Date("2026-05-01T12:00:00Z");

    const pendingId = await service.profile({
      userId: "u1",
      userName: "小明",
      name: "小明",
      personality: "活泼",
      background: "住在海边",
      preferences: "喜欢猫",
      price: 100,
      now,
    });

    expect(await balanceOf("u1")).toBe(400);
    const rows = await db
      .select()
      .from(pendingSubmissions)
      .where(eq(pendingSubmissions.id, pendingId));
    expect(rows[0]?.entryType).toBe("community_member");
    expect(rows[0]?.proposerId).toBe("u1");
    expect(rows[0]?.data["name"]).toBe("小明");
    expect(rows[0]?.data["discord_id"]).toBe("u1");
    expect(rows[0]?.expiresAt.getTime()).toBe(now.getTime() + 5 * 60_000);
  });

  it("名称或性格为空时不扣款也不建 pending", async () => {
    db = await createTestDb();
    await db.insert(balances).values({ userId: "u1", balance: 500 });
    const service = createSubmissions({ db, embedder, economy: testEconomy() });

    await expect(
      service.profile({
        userId: "u1",
        userName: "小明",
        name: " ",
        personality: "活泼",
        price: 100,
        now: new Date(),
      }),
    ).rejects.toBeInstanceOf(UserError);

    expect(await balanceOf("u1")).toBe(500);
    expect(await db.select().from(pendingSubmissions)).toHaveLength(0);
  });

  it("pending 写入失败时自动退款", async () => {
    db = await createTestDb();
    await db.insert(balances).values({ userId: "u1", balance: 500 });
    const service = createSubmissions({
      db: failingInsertDb(db),
      embedder,
      economy: testEconomy(),
    });

    await expect(
      service.profile({
        userId: "u1",
        userName: "小明",
        name: "小明",
        personality: "活泼",
        price: 100,
        now: new Date(),
      }),
    ).rejects.toThrow("insert failed");

    expect(await balanceOf("u1")).toBe(500);
    const flows = await db
      .select()
      .from(transactions)
      .where(eq(transactions.userId, "u1"));
    expect(flows.map((flow) => flow.amount).sort((a, b) => a - b)).toEqual([
      -100, 100,
    ]);
  });
});

describe("createSubmissions.worldBook", () => {
  it("先校验类别和必填字段，再扣款", async () => {
    db = await createTestDb();
    await db.insert(balances).values({ userId: "u1", balance: 500 });
    const service = createSubmissions({ db, embedder, economy: testEconomy() });

    await expect(
      service.worldBook({
        userId: "u1",
        userName: "小明",
        category: "不存在的类别",
        title: "标题",
        content: "内容",
        price: 100,
        now: new Date(),
        direct: false,
      }),
    ).rejects.toBeInstanceOf(UserError);
    await expect(
      service.worldBook({
        userId: "u1",
        userName: "小明",
        category: "社区信息",
        title: "",
        content: "内容",
        price: 100,
        now: new Date(),
        direct: false,
      }),
    ).rejects.toBeInstanceOf(UserError);

    expect(await balanceOf("u1")).toBe(500);
    expect(await db.select().from(pendingSubmissions)).toHaveLength(0);
  });

  it("普通投稿扣款并写 pending", async () => {
    db = await createTestDb();
    await db.insert(balances).values({ userId: "u1", balance: 200 });
    const service = createSubmissions({ db, embedder, economy: testEconomy() });
    const now = new Date("2026-05-01T12:00:00Z");

    const outcome = await service.worldBook({
      userId: "u1",
      userName: "小明",
      category: "社区信息",
      title: "猫咖",
      content: "学校旁边有一家猫咖",
      price: 50,
      now,
      direct: false,
    });
    if (outcome === "added") throw new Error("expected pending id");

    expect(await balanceOf("u1")).toBe(150);
    const rows = await db
      .select()
      .from(pendingSubmissions)
      .where(eq(pendingSubmissions.id, outcome));
    expect(rows[0]?.entryType).toBe("general_knowledge");
    expect(rows[0]?.data["category_name"]).toBe("社区信息");
    expect(rows[0]?.data["purchase_info"]).toEqual({ price: 50 });
  });

  it("开发者直写直接落文档和切块，不进 pending", async () => {
    db = await createTestDb();
    const service = createSubmissions({
      db,
      embedder,
      economy: testEconomy(),
    });

    const outcome = await service.worldBook({
      userId: "dev",
      userName: "开发者",
      category: "俚语",
      title: "猫猫头",
      content: "指可爱的人",
      price: 0,
      now: new Date("2026-05-01T12:00:00Z"),
      direct: true,
    });

    expect(outcome).toBe("added");
    expect(await db.select().from(pendingSubmissions)).toHaveLength(0);
    const docs = await db.select().from(documents);
    expect(docs).toHaveLength(1);
    expect(docs[0]?.kind).toBe("general");
    expect(docs[0]?.title).toBe("猫猫头");
    const stored = await db
      .select()
      .from(chunks)
      .where(eq(chunks.documentId, docs[0]!.id));
    expect(stored.length).toBeGreaterThan(0);
    expect(stored[0]?.text).toContain("猫猫头");
  });

  it("pending 写入失败时自动退款", async () => {
    db = await createTestDb();
    await db.insert(balances).values({ userId: "u1", balance: 200 });
    const service = createSubmissions({
      db: failingInsertDb(db),
      embedder,
      economy: testEconomy(),
    });

    await expect(
      service.worldBook({
        userId: "u1",
        userName: "小明",
        category: "社区文化",
        title: "标题",
        content: "内容",
        price: 50,
        now: new Date(),
        direct: false,
      }),
    ).rejects.toThrow("insert failed");

    expect(await balanceOf("u1")).toBe(200);
  });
});

describe("createSubmissions.workEvent", () => {
  it("校验奖励区间和倍率", async () => {
    db = await createTestDb();
    const service = createSubmissions({ db, embedder, economy: testEconomy() });
    const base = {
      userId: "u1",
      userName: "小明",
      name: "午夜牛郎",
      description: "服务描述",
      now: new Date(),
    };

    await expect(
      service.workEvent({ ...base, rewardMin: 100, rewardMax: 300 }),
    ).rejects.toBeInstanceOf(UserError);
    await expect(
      service.workEvent({ ...base, rewardMin: 400, rewardMax: 300 }),
    ).rejects.toBeInstanceOf(UserError);
    await expect(
      service.workEvent({
        ...base,
        rewardMin: 200,
        rewardMax: 300,
        good: { text: "小费", modifier: 3 },
      }),
    ).rejects.toBeInstanceOf(UserError);

    expect(await db.select().from(pendingSubmissions)).toHaveLength(0);
  });

  it("合法投稿写 work_event pending", async () => {
    db = await createTestDb();
    const service = createSubmissions({ db, embedder, economy: testEconomy() });
    const pendingId = await service.workEvent({
      userId: "u1",
      userName: "小明",
      name: "午夜牛郎",
      description: "服务描述",
      rewardMin: 200,
      rewardMax: 300,
      good: { text: "客人满意", modifier: 1.5 },
      bad: { text: "被查房", modifier: -1 },
      now: new Date(),
    });

    const rows = await db
      .select()
      .from(pendingSubmissions)
      .where(
        and(
          eq(pendingSubmissions.id, pendingId),
          eq(pendingSubmissions.entryType, "work_event"),
        ),
      );
    expect(rows[0]?.data["reward_range_min"]).toBe(200);
    expect(rows[0]?.data["good_event_modifier"]).toBe(1.5);
  });
});
