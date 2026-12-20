import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@bg/db";
import { conversationBlocks, memoryNotes, memberTurns } from "@bg/db";
import type {
  MemoryBlockDetail,
  MemoryBlockSummary,
  MemoryNote,
} from "./types.ts";

const PREVIEW_LENGTH = 500;

export interface MemoryService {
  blocks(
    userId: string,
    page: number,
    pageSize: number,
  ): Promise<{ total: number; items: MemoryBlockSummary[] }>;
  block(userId: string, id: number): Promise<MemoryBlockDetail | undefined>;
  deleteBlock(userId: string, id: number): Promise<void>;
  deleteRecent(userId: string, n: number): Promise<number>;
  deleteAllBlocks(userId: string): Promise<number>;
  clearAll(userId: string): Promise<void>;
  notes(userId: string): Promise<MemoryNote[]>;
  deleteNote(userId: string, id: number): Promise<void>;
  deleteAllNotes(userId: string): Promise<number>;
}

export function createMemory(db: Db): MemoryService {
  return {
    async blocks(userId, page, pageSize) {
      const safePage = Math.max(1, Math.floor(page));
      const safeSize = Math.max(1, Math.floor(pageSize));
      const [totalRow] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(conversationBlocks)
        .where(eq(conversationBlocks.discordId, userId));
      const rows = await db
        .select({
          id: conversationBlocks.id,
          start: conversationBlocks.startTime,
          end: conversationBlocks.endTime,
          count: conversationBlocks.messageCount,
          text: conversationBlocks.conversationText,
        })
        .from(conversationBlocks)
        .where(eq(conversationBlocks.discordId, userId))
        .orderBy(desc(conversationBlocks.startTime), desc(conversationBlocks.id))
        .limit(safeSize)
        .offset((safePage - 1) * safeSize);

      return {
        total: totalRow?.count ?? 0,
        items: rows.map((row) => ({
          id: row.id,
          start: row.start,
          end: row.end,
          count: row.count,
          preview: row.text.slice(0, PREVIEW_LENGTH),
        })),
      };
    },

    async block(userId, id) {
      const [row] = await db
        .select({
          id: conversationBlocks.id,
          start: conversationBlocks.startTime,
          end: conversationBlocks.endTime,
          count: conversationBlocks.messageCount,
          text: conversationBlocks.conversationText,
        })
        .from(conversationBlocks)
        .where(
          and(
            eq(conversationBlocks.id, id),
            eq(conversationBlocks.discordId, userId),
          ),
        )
        .limit(1);
      if (!row) return undefined;
      return {
        id: row.id,
        start: row.start,
        end: row.end,
        count: row.count,
        text: row.text,
      };
    },

    async deleteBlock(userId, id) {
      // 旧面板删块后同时清掉未成块的最近对话，避免它们很快又拼回记忆。
      await db.transaction(async (tx) => {
        await tx
          .delete(conversationBlocks)
          .where(
            and(
              eq(conversationBlocks.id, id),
              eq(conversationBlocks.discordId, userId),
            ),
          );
        await tx.delete(memberTurns).where(eq(memberTurns.userId, userId));
      });
    },

    async deleteRecent(userId, n) {
      const count = Math.max(0, Math.floor(n));
      if (count === 0) return 0;
      return db.transaction(async (tx) => {
        const ids = await tx
          .select({ id: conversationBlocks.id })
          .from(conversationBlocks)
          .where(eq(conversationBlocks.discordId, userId))
          .orderBy(desc(conversationBlocks.startTime), desc(conversationBlocks.id))
          .limit(count);
        if (ids.length === 0) return 0;
        await tx.delete(conversationBlocks).where(
          inArray(
            conversationBlocks.id,
            ids.map((row) => row.id),
          ),
        );
        await tx.delete(memberTurns).where(eq(memberTurns.userId, userId));
        return ids.length;
      });
    },

    async deleteAllBlocks(userId) {
      return db.transaction(async (tx) => {
        const deleted = await tx
          .delete(conversationBlocks)
          .where(eq(conversationBlocks.discordId, userId))
          .returning({ id: conversationBlocks.id });
        await tx.delete(memberTurns).where(eq(memberTurns.userId, userId));
        return deleted.length;
      });
    },

    async clearAll(userId) {
      await db.transaction(async (tx) => {
        await tx
          .delete(conversationBlocks)
          .where(eq(conversationBlocks.discordId, userId));
        await tx.delete(memberTurns).where(eq(memberTurns.userId, userId));
        await tx.delete(memoryNotes).where(eq(memoryNotes.userId, userId));
      });
    },

    async notes(userId) {
      const rows = await db
        .select({
          id: memoryNotes.id,
          category: memoryNotes.category,
          content: memoryNotes.content,
        })
        .from(memoryNotes)
        .where(eq(memoryNotes.userId, userId))
        .orderBy(asc(memoryNotes.createdAt), asc(memoryNotes.id));
      return rows;
    },

    async deleteNote(userId, id) {
      await db
        .delete(memoryNotes)
        .where(and(eq(memoryNotes.id, id), eq(memoryNotes.userId, userId)));
    },

    async deleteAllNotes(userId) {
      const deleted = await db
        .delete(memoryNotes)
        .where(eq(memoryNotes.userId, userId))
        .returning({ id: memoryNotes.id });
      return deleted.length;
    },
  };
}
