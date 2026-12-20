import { halfvec1024 } from "./vector.ts";
import {
  bigint,
  bigserial,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const knowledgeSchema = pgSchema("knowledge");

export const documents = knowledgeSchema.table(
  "documents",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    /** general | member | tutorial | forum_thread */
    kind: text("kind").notNull(),
    /** 旧系统的稳定业务 ID（world book id / 帖子 id 等） */
    externalId: text("external_id").notNull(),
    guildId: text("guild_id"),
    channelId: text("channel_id"),
    threadId: text("thread_id"),
    authorId: text("author_id"),
    title: text("title"),
    content: text("content").notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("documents_kind_external_idx").on(t.kind, t.externalId),
    index("documents_kind_author_idx").on(t.kind, t.authorId),
    index("documents_kind_thread_idx").on(t.kind, t.threadId),
    index("documents_kind_guild_channel_idx").on(t.kind, t.guildId, t.channelId),
  ],
);

export const chunks = knowledgeSchema.table(
  "chunks",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    documentId: bigint("document_id", { mode: "number" })
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    chunkIndex: integer("chunk_index").notNull(),
    text: text("text").notNull(),
    /** qwen3-embedding:0.6b，1024 维；迁移时原样复制，不重算 */
    embedding: halfvec1024("embedding"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("chunks_document_index_idx").on(t.documentId, t.chunkIndex),
    index("chunks_embedding_hnsw")
      .using("hnsw", t.embedding.op("halfvec_cosine_ops"))
      .with({ m: 16, ef_construction: 64 }),
  ],
);

export const pendingSubmissions = knowledgeSchema.table(
  "pending_submissions",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    entryType: text("entry_type").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
    messageId: text("message_id").notNull(),
    channelId: text("channel_id").notNull(),
    guildId: text("guild_id").notNull(),
    proposerId: text("proposer_id").notNull(),
    status: text("status").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("pending_submissions_status_idx").on(t.status, t.expiresAt)],
);

export const knowledgeTables = { documents, chunks, pendingSubmissions };
