import { and, eq } from "drizzle-orm";
import type { Snowflake } from "@bg/core";
import type { Db } from "../client.ts";
import { activityIntents } from "../schema/index.ts";

/** 启动 Discord Activity 前记下用户要去的小应用；lobby 读它决定路由。 */
export function createActivityIntentRepo(db: Db) {
  return {
    async set(userId: Snowflake, intent: string, now: Date): Promise<void> {
      await db
        .insert(activityIntents)
        .values({ userId, intent, updatedAt: now })
        .onConflictDoUpdate({ target: activityIntents.userId, set: { intent, updatedAt: now } });
    },
    async cancelWorld(userId: Snowflake, now: Date): Promise<void> {
      await db.delete(activityIntents).where(and(eq(activityIntents.userId, userId),
        eq(activityIntents.intent, 'world'), eq(activityIntents.updatedAt, now)));
    },
    /** 读出并删除（一次性）；lobby 打开时调用 */
    async consume(userId: Snowflake): Promise<string | undefined> {
      const [row] = await db
        .delete(activityIntents)
        .where(eq(activityIntents.userId, userId))
        .returning({ intent: activityIntents.intent });
      return row?.intent;
    },
  };
}
