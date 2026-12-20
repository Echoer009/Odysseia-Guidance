import {
  bigserial,
  boolean,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const adminSchema = pgSchema("admin");

export const auditLog = adminSchema.table("audit_log", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  userId: text("user_id").notNull(),
  action: text("action").notNull(),
  targetType: text("target_type").notNull(),
  targetId: text("target_id").notNull().default(""),
  detail: jsonb("detail"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const contentFilterKeywords = adminSchema.table(
  "content_filter_keywords",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    keyword: text("keyword").notNull(),
    ignored: boolean("ignored").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("content_filter_keywords_keyword_idx").on(t.keyword)],
);

export const adminTables = { auditLog, contentFilterKeywords };
