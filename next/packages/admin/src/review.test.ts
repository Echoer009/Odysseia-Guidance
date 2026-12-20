import { afterEach, describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import {
  balances,
  chunks,
  closeTestDb,
  createTestDb,
  createUserContextRepo,
  documents,
  pendingSubmissions,
  workEvents,
  type Db,
} from "@bg/db";
import { createIlikeLexical, searchWorldBook } from "@bg/tools";
import { createReview, DEFAULT_REVIEW_SETTINGS } from "./review.ts";
import { createSubmissions, type SubmissionsService } from "./submissions.ts";
import { createTestEconomy, testEmbedder } from "./test-helpers.ts";

let db: Db;

afterEach(async () => {
  await closeTestDb(db);
});

const now = new Date("2026-05-01T12:00:00Z");

function generalSubmission(userId = "u1", price = 0) {
  return {
    userId,
    userName: "小明",
    category: "社区信息",
    title: "猫咖",
    content: "学校旁边有一家猫咖，里面的猫很亲人。",
    price,
    now,
    direct: false,
  };
}

async function worldBookPending(
  submissions: SubmissionsService,
  price = 0,
): Promise<number> {
  const outcome = await submissions.worldBook(generalSubmission("u1", price));
  if (outcome === "added") throw new Error("expected pending id");
  return outcome;
}

describe("createReview.vote", () => {
  it("同一人重复投票只算一票，改票会改计数", async () => {
    db = await createTestDb();
    const recorder = createTestEconomy(db);
    const submissions = createSubmissions({
      db,
      embedder: testEmbedder,
      economy: recorder.economy,
    });
    const review = createReview({
      db,
      embedder: testEmbedder,
      settings: DEFAULT_REVIEW_SETTINGS,
      economy: recorder.economy,
    });
    const pendingId = await worldBookPending(submissions);

    const first = await review.vote(pendingId, "v1", true, now);
    expect(first).toMatchObject({
      approvals: 1,
      rejections: 0,
      status: "pending",
    });
    const second = await review.vote(pendingId, "v1", true, now);
    expect(second.approvals).toBe(1);

    const changed = await review.vote(pendingId, "v1", false, now);
    expect(changed).toMatchObject({ approvals: 0, rejections: 1 });
  });

  it("普通达到通过阈值后仍等到期结算，到期后通过并可检索", async () => {
    db = await createTestDb();
    const recorder = createTestEconomy(db);
    const submissions = createSubmissions({
      db,
      embedder: testEmbedder,
      economy: recorder.economy,
    });
    const review = createReview({
      db,
      embedder: testEmbedder,
      settings: DEFAULT_REVIEW_SETTINGS,
      economy: recorder.economy,
    });
    const pendingId = await worldBookPending(submissions);

    for (const voter of ["v1", "v2", "v3"]) {
      await review.vote(pendingId, voter, true, now);
    }
    const beforeExpiry = await db
      .select()
      .from(pendingSubmissions)
      .where(eq(pendingSubmissions.id, pendingId));
    expect(beforeExpiry[0]?.status).toBe("pending");

    const settled = await review.expire(new Date(now.getTime() + 6 * 60_000));
    expect(settled).toHaveLength(1);
    expect(settled[0]).toMatchObject({
      pendingId,
      status: "approved",
      approvals: 3,
    });

    const docs = await db
      .select()
      .from(documents)
      .where(eq(documents.kind, "general"));
    expect(docs).toHaveLength(1);
    const storedChunks = await db
      .select()
      .from(chunks)
      .where(eq(chunks.documentId, docs[0]!.id));
    expect(storedChunks.length).toBeGreaterThan(0);

    const outcome = await searchWorldBook(
      { db, embedder: testEmbedder, lexical: createIlikeLexical(db) },
      "猫咖",
    );
    expect(outcome.results.length).toBeGreaterThan(0);
    expect(outcome.text).toContain("学校旁边");
  });

  it("达到即时通过阈值立刻写入工作事件", async () => {
    db = await createTestDb();
    const recorder = createTestEconomy(db);
    const submissions = createSubmissions({
      db,
      embedder: testEmbedder,
      economy: recorder.economy,
    });
    const review = createReview({
      db,
      embedder: testEmbedder,
      settings: DEFAULT_REVIEW_SETTINGS,
      economy: recorder.economy,
    });
    const pendingId = await submissions.workEvent({
      userId: "u1",
      userName: "小明",
      name: "午夜牛郎",
      description: "服务描述",
      rewardMin: 200,
      rewardMax: 300,
      now,
    });

    await review.vote(pendingId, "v1", true, now);
    await review.vote(pendingId, "v2", true, now);
    const final = await review.vote(pendingId, "v3", true, now);
    expect(final.status).toBe("approved");

    const events = await db.select().from(workEvents);
    expect(events).toHaveLength(1);
    expect(events[0]?.name).toBe("午夜牛郎");
    expect(events[0]?.createdBy).toBe("u1");
  });

  it("达到否决阈值立刻否决并退款", async () => {
    db = await createTestDb();
    await db.insert(balances).values({ userId: "u1", balance: 500 });
    const recorder = createTestEconomy(db);
    const submissions = createSubmissions({
      db,
      embedder: testEmbedder,
      economy: recorder.economy,
    });
    const review = createReview({
      db,
      embedder: testEmbedder,
      settings: DEFAULT_REVIEW_SETTINGS,
      economy: recorder.economy,
    });
    const pendingId = await worldBookPending(submissions, 100);
    expect(recorder.charges).toHaveLength(1);

    let state = await review.vote(pendingId, "v1", false, now);
    for (const voter of ["v2", "v3", "v4"]) {
      state = await review.vote(pendingId, voter, false, now);
    }
    expect(state.status).toBe("pending");
    state = await review.vote(pendingId, "v5", false, now);
    expect(state.status).toBe("rejected");

    const balanceRows = await db
      .select({ balance: balances.balance })
      .from(balances)
      .where(eq(balances.userId, "u1"));
    expect(balanceRows[0]?.balance).toBe(500);
    expect(recorder.refunds).toHaveLength(1);
    expect(recorder.refunds[0]?.amount).toBe(100);
  });
});

describe("createReview.expire", () => {
  it("到期未达通过阈值则否决并退款", async () => {
    db = await createTestDb();
    await db.insert(balances).values({ userId: "u1", balance: 500 });
    const recorder = createTestEconomy(db);
    const submissions = createSubmissions({
      db,
      embedder: testEmbedder,
      economy: recorder.economy,
    });
    const review = createReview({
      db,
      embedder: testEmbedder,
      settings: DEFAULT_REVIEW_SETTINGS,
      economy: recorder.economy,
    });
    const pendingId = await submissions.profile({
      userId: "u1",
      userName: "小明",
      name: "小明",
      personality: "活泼",
      price: 100,
      now,
    });
    await review.vote(pendingId, "v1", true, now);

    const settled = await review.expire(new Date(now.getTime() + 6 * 60_000));
    expect(settled[0]?.status).toBe("rejected");
    expect(recorder.refunds[0]?.amount).toBe(100);
    const rows = await db
      .select({ balance: balances.balance })
      .from(balances)
      .where(eq(balances.userId, "u1"));
    expect(rows[0]?.balance).toBe(500);
  });

  it("名片审核通过后用户上下文能读到资料", async () => {
    db = await createTestDb();
    const recorder = createTestEconomy(db);
    const submissions = createSubmissions({
      db,
      embedder: testEmbedder,
      economy: recorder.economy,
    });
    const review = createReview({
      db,
      embedder: testEmbedder,
      settings: DEFAULT_REVIEW_SETTINGS,
      economy: recorder.economy,
    });
    const pendingId = await submissions.profile({
      userId: "u1",
      userName: "小明",
      name: "小明",
      personality: "活泼",
      background: "住在海边",
      preferences: "喜欢猫",
      price: 0,
      now,
    });
    await review.vote(pendingId, "v1", true, now);
    await review.vote(pendingId, "v2", true, now);

    const settled = await review.expire(new Date(now.getTime() + 6 * 60_000));
    expect(settled[0]?.status).toBe("approved");

    const context = await createUserContextRepo(db).load("u1");
    expect(context.profile?.name).toBe("小明");
    expect(context.profile?.personality).toBe("活泼");
    expect(context.profile?.preferences).toBe("喜欢猫");
  });
});
