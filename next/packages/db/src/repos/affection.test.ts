import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  affection,
  closeTestDb,
  configOverrides,
  createAffectionRepo,
  createTestDb,
  type Db,
} from "../index.ts";
import { asc, eq } from "drizzle-orm";

let db: Db;

beforeEach(async () => {
  db = await createTestDb();
});

afterEach(async () => {
  await closeTestDb(db);
});

async function points(): Promise<number[]> {
  const rows = await db
    .select({ points: affection.points })
    .from(affection)
    .orderBy(asc(affection.userId));
  return rows.map((row) => row.points);
}

describe("affection repo", () => {
  it("skips the increase when the roll exceeds the chance", async () => {
    const repo = createAffectionRepo(db);
    const now = new Date("2026-12-08T02:00:00Z");

    expect(await repo.onChat("u1", now, () => 0.9)).toBe(0);
    expect(await db.select().from(affection)).toHaveLength(0);
  });

  it("adds when the chance is 1 even on the highest roll", async () => {
    await db.insert(configOverrides).values({
      key: "affection.config",
      value: { INCREASE_CHANCE: 1 },
    });
    const repo = createAffectionRepo(db);
    const now = new Date("2026-12-08T02:00:00Z");

    expect(await repo.onChat("u1", now, () => 1)).toBe(1);
    const [row] = await db.select().from(affection);
    expect(row!.points).toBe(1);
    expect(row!.dailyGain).toBe(1);
    expect(row!.lastUpdateDate).toBe("2026-12-08");
  });

  it("resets the daily gain after a Beijing day boundary", async () => {
    await db.insert(affection).values({
      userId: "u1",
      points: 5,
      dailyGain: 20,
      lastUpdateDate: "2026-12-07",
      lastInteractionDate: "2026-12-07",
    });
    const repo = createAffectionRepo(db);
    // 2026-12-07T16:30Z 是北京时间 2026-12-08 00:30。
    const now = new Date("2026-12-07T16:30:00Z");

    expect(await repo.onChat("u1", now, () => 0)).toBe(1);
    const [row] = await db.select().from(affection);
    expect(row!.points).toBe(6);
    expect(row!.dailyGain).toBe(1);
    expect(row!.lastUpdateDate).toBe("2026-12-08");
  });

  it("stops adding once the same-day cap is reached", async () => {
    await db.insert(affection).values({
      userId: "u1",
      points: 5,
      dailyGain: 20,
      lastUpdateDate: "2026-12-08",
    });
    const repo = createAffectionRepo(db);
    const now = new Date("2026-12-08T02:00:00Z");

    expect(await repo.onChat("u1", now, () => 0)).toBe(0);
    const [row] = await db.select().from(affection);
    expect(row!.points).toBe(5);
    expect(row!.dailyGain).toBe(20);
  });

  it("truncates the amount at the daily cap", async () => {
    await db.insert(configOverrides).values({
      key: "affection.config",
      value: { DAILY_CHAT_AFFECTION_CAP: 3, INCREASE_AMOUNT: 5 },
    });
    const repo = createAffectionRepo(db);
    const now = new Date("2026-12-08T02:00:00Z");

    expect(await repo.onChat("u1", now, () => 0)).toBe(3);
    expect(await repo.onChat("u1", now, () => 0)).toBe(0);
    const [row] = await db.select().from(affection);
    expect(row!.points).toBe(3);
    expect(row!.dailyGain).toBe(3);
  });

  it("fluctuates every user inside the configured range", async () => {
    await db.insert(affection).values([
      { userId: "a", points: 10 },
      { userId: "b", points: -5 },
    ]);
    const repo = createAffectionRepo(db);

    await repo.applyDailyFluctuation();
    const values = await points();
    expect(values[0]).toBeGreaterThanOrEqual(7);
    expect(values[0]).toBeLessThanOrEqual(18);
    expect(values[1]).toBeGreaterThanOrEqual(-8);
    expect(values[1]).toBeLessThanOrEqual(3);
    expect(Number.isInteger(values[0])).toBe(true);
    expect(Number.isInteger(values[1])).toBe(true);
  });
});
