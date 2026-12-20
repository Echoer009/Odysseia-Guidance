import { and, desc, eq, sql } from "drizzle-orm";
import { splitChunks, toVectorLiteral, UserError, type Embedder } from "@bg/core";
import type { Db } from "@bg/db";
import { chunks, documents, tutorialThreadSettings } from "@bg/db";
import type { TutorialDetail, TutorialSummary } from "./types.ts";

export type TutorialMode = "ISOLATED" | "PRIORITY";

export interface TutorialService {
  list(authorId: string): Promise<TutorialSummary[]>;
  get(authorId: string, id: number): Promise<TutorialDetail | undefined>;
  add(input: {
    authorId: string;
    threadId: string;
    title: string;
    content: string;
    now: Date;
  }): Promise<number>;
  update(
    authorId: string,
    id: number,
    title: string,
    content: string,
    now: Date,
  ): Promise<void>;
  remove(authorId: string, id: number): Promise<void>;
  searchMode(threadId: string): Promise<TutorialMode>;
  toggleSearchMode(threadId: string): Promise<TutorialMode>;
}

export function createTutorials(deps: {
  db: Db;
  embedder: Embedder;
}): TutorialService {
  const { db, embedder } = deps;

  /** 教程按知识库统一规则切块，块前缀带标题，检索结果能看出出处。 */
  async function embedChunks(
    documentId: number,
    title: string,
    content: string,
    now: Date,
  ): Promise<(typeof chunks.$inferInsert)[]> {
    const texts = splitChunks(content).map((chunk) => `${title}\n${chunk}`);
    const vectors = await embedder.embed(texts);
    return texts.map((text, chunkIndex) => ({
      documentId,
      chunkIndex,
      text,
      embedding: toVectorLiteral(vectors[chunkIndex]!),
      createdAt: now,
    }));
  }

  async function currentMode(threadId: string): Promise<TutorialMode> {
    const [row] = await db
      .select({ searchMode: tutorialThreadSettings.searchMode })
      .from(tutorialThreadSettings)
      .where(eq(tutorialThreadSettings.threadId, threadId))
      .limit(1);
    return row?.searchMode === "PRIORITY" ? "PRIORITY" : "ISOLATED";
  }

  return {
    async list(authorId) {
      return db
        .select({
          id: documents.id,
          title: documents.title,
          threadId: documents.threadId,
          createdAt: documents.createdAt,
        })
        .from(documents)
        .where(
          and(eq(documents.kind, "tutorial"), eq(documents.authorId, authorId)),
        )
        .orderBy(desc(documents.createdAt), desc(documents.id))
        .then((rows) =>
          rows.map((row) => ({
            id: row.id,
            title: row.title ?? `教程 ${row.id}`,
            threadId: row.threadId,
            createdAt: row.createdAt,
          })),
        );
    },

    async get(authorId, id) {
      const [row] = await db
        .select({
          id: documents.id,
          title: documents.title,
          content: documents.content,
        })
        .from(documents)
        .where(
          and(
            eq(documents.id, id),
            eq(documents.kind, "tutorial"),
            eq(documents.authorId, authorId),
          ),
        )
        .limit(1);
      if (!row) return undefined;
      return {
        id: row.id,
        title: row.title ?? `教程 ${row.id}`,
        content: row.content,
      };
    },

    async add(input) {
      return db.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(documents)
          .values({
            kind: "tutorial",
            externalId: `manual:${crypto.randomUUID()}`,
            threadId: input.threadId,
            authorId: input.authorId,
            title: input.title,
            content: input.content,
            metadata: { author: input.authorId },
            createdAt: input.now,
            updatedAt: input.now,
          })
          .returning({ id: documents.id });
        const documentId = inserted!.id;
        await tx.insert(chunks).values(await embedChunks(documentId, input.title, input.content, input.now));
        return documentId;
      });
    },

    async update(authorId, id, title, content, now) {
      const [owned] = await db
        .select({ id: documents.id })
        .from(documents)
        .where(
          and(
            eq(documents.id, id),
            eq(documents.kind, "tutorial"),
            eq(documents.authorId, authorId),
          ),
        )
        .limit(1);
      if (!owned) throw new UserError("你只能管理自己提交的教程。");

      const rows = await embedChunks(id, title, content, now);
      await db.transaction(async (tx) => {
        const updated = await tx
          .update(documents)
          .set({ title, content, updatedAt: now })
          .where(
            and(
              eq(documents.id, id),
              eq(documents.kind, "tutorial"),
              eq(documents.authorId, authorId),
            ),
          )
          .returning({ id: documents.id });
        if (updated.length === 0) throw new UserError("你只能管理自己提交的教程。");
        await tx.delete(chunks).where(eq(chunks.documentId, id));
        await tx.insert(chunks).values(rows);
      });
    },

    async remove(authorId, id) {
      const deleted = await db
        .delete(documents)
        .where(
          and(
            eq(documents.id, id),
            eq(documents.kind, "tutorial"),
            eq(documents.authorId, authorId),
          ),
        )
        .returning({ id: documents.id });
      if (deleted.length === 0) throw new UserError("你只能管理自己提交的教程。");
    },

    searchMode: currentMode,

    async toggleSearchMode(threadId) {
      const current = await currentMode(threadId);
      const next: TutorialMode = current === "ISOLATED" ? "PRIORITY" : "ISOLATED";
      await db
        .insert(tutorialThreadSettings)
        .values({ threadId, searchMode: next })
        .onConflictDoUpdate({
          target: tutorialThreadSettings.threadId,
          set: { searchMode: next, updatedAt: sql`now()` },
        });
      return next;
    },
  };
}
