import { sql } from "drizzle-orm";
import type { Db } from "../client.ts";
import { dailyReplyStats } from "../schema/index.ts";
import { beijingDate } from "./affection.ts";

/** 每发出一条回复记一次，按北京日期累加；日记的“我回复了你们多少次”读它 */
export function createReplyStatsRepo(db: Db) {
  return {
    async record(now: Date): Promise<void> {
      await db
        .insert(dailyReplyStats)
        .values({ statDate: beijingDate(now), replyCount: 1 })
        .onConflictDoUpdate({
          target: dailyReplyStats.statDate,
          set: { replyCount: sql`${dailyReplyStats.replyCount} + 1` },
        });
    },
  };
}
