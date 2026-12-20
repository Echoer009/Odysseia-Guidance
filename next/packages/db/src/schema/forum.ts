import { boolean, pgSchema, text, timestamp } from "drizzle-orm/pg-core";

export const forumSchema = pgSchema("forum");

export const processedThreads = forumSchema.table("processed_threads", {
  threadId: text("thread_id").primaryKey(),
  processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
});

export const backfillStatus = forumSchema.table("backfill_status", {
  channelId: text("channel_id").primaryKey(),
  oldestKnownTimestamp: timestamp("oldest_known_timestamp", { withTimezone: true }),
  isComplete: boolean("is_complete").notNull().default(false),
});

export const forumTables = { processedThreads, backfillStatus };
