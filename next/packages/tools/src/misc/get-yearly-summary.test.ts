import { afterEach, expect, it } from "bun:test";
import { closeTestDb, createTestDb, yearlySummaryLog, type Db } from "@bg/db";
import { createGetYearlySummaryTool, YEARLY_SUMMARY_LIMIT } from "./get-yearly-summary.ts";
import { createFakeDiscord, makeInput } from "./test-helpers.ts";

let db: Db;

afterEach(async () => {
  if (db) await closeTestDb(db);
});

it("每人每年最多发 3 次，往年的记录不占今年额度", async () => {
  db = await createTestDb();
  const discord = createFakeDiscord();
  const input = makeInput({ now: new Date("2026-12-07T03:00:00.000Z") });
  await db.insert(yearlySummaryLog).values({ userId: input.author.id, year: 2025 });
  const tool = createGetYearlySummaryTool({ db, discord })(input);

  for (let i = 0; i < YEARLY_SUMMARY_LIMIT; i++) {
    const result = await tool.execute(`call-${i}`, {});
    expect(result.details).toMatchObject({ status: "success" });
  }
  const blocked = await tool.execute("call-over", {});
  expect(blocked.details).toMatchObject({ status: "limit_reached" });
  expect(discord.sentDms).toHaveLength(YEARLY_SUMMARY_LIMIT);
});
