import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Snowflake } from "@bg/core";
import type { Db } from "../client.ts";
import {
  affection,
  blacklists,
  contentFilterKeywords,
  conversationBlocks,
  memberTurns,
  warnings,
} from "../schema/index.ts";

export interface ContentFilterRepoOptions {
  /** 旧实现的关键词缓存没有 TTL；这里给热路径一个上限，管理端改动最多晚一分钟生效。 */
  cacheTtlMs?: number;
  now?: () => number;
}

export interface ContentFilterRepo {
  getActiveKeywords(): Promise<string[]>;
  listWithStatus(): Promise<{ keyword: string; ignored: boolean }[]>;
  addKeyword(keyword: string): Promise<boolean>;
  removeKeyword(keyword: string): Promise<boolean>;
  ignoreKeywords(keywords: string[]): Promise<void>;
  unignoreKeyword(keyword: string): Promise<void>;
  /** 旧 warning_service.record_warning_and_check_blacklist：警告即临时封禁并清空计数。 */
  recordWarning(
    userId: Snowflake,
    guildId: Snowflake,
    expiresAt: Date,
    now: Date,
  ): Promise<void>;
  banUser(userId: Snowflake, guildId: Snowflake, expiresAt: Date): Promise<void>;
  deleteRecentBlocks(userId: Snowflake, count: number): Promise<number>;
  clearMemberTurns(userId: Snowflake): Promise<void>;
}

const KEYWORDS_CACHE_TTL_MS = 60_000;
/** 旧 AFFECTION_CONFIG["BLACKLIST_PENALTY"]。 */
const BLACKLIST_AFFECTION_PENALTY = -10;

function normalize(keyword: string): string {
  return keyword.trim().toLowerCase();
}

export function createContentFilterRepo(
  db: Db,
  options: ContentFilterRepoOptions = {},
): ContentFilterRepo {
  const ttlMs = options.cacheTtlMs ?? KEYWORDS_CACHE_TTL_MS;
  const clock = options.now ?? Date.now;
  let cache: { keywords: string[]; loadedAt: number } | undefined;

  function invalidate(): void {
    cache = undefined;
  }

  async function addBlacklist(
    userId: Snowflake,
    guildId: Snowflake,
    expiresAt: Date,
  ): Promise<void> {
    const existing = await db
      .select({ id: blacklists.id })
      .from(blacklists)
      .where(and(eq(blacklists.userId, userId), eq(blacklists.guildId, guildId)))
      .limit(1);
    if (existing[0]) {
      await db
        .update(blacklists)
        .set({ expiresAt })
        .where(eq(blacklists.id, existing[0].id));
      return;
    }
    await db.insert(blacklists).values({ userId, guildId, expiresAt });
  }

  return {
    async getActiveKeywords(): Promise<string[]> {
      if (cache && clock() - cache.loadedAt < ttlMs) return cache.keywords;
      const rows = await db
        .select({ keyword: contentFilterKeywords.keyword })
        .from(contentFilterKeywords)
        .where(eq(contentFilterKeywords.ignored, false));
      const keywords = rows.map((row) => row.keyword);
      cache = { keywords, loadedAt: clock() };
      return keywords;
    },

    async listWithStatus() {
      return db
        .select({
          keyword: contentFilterKeywords.keyword,
          ignored: contentFilterKeywords.ignored,
        })
        .from(contentFilterKeywords)
        .orderBy(asc(contentFilterKeywords.keyword));
    },

    async addKeyword(keyword: string): Promise<boolean> {
      const normalized = normalize(keyword);
      if (!normalized) return false;
      const inserted = await db
        .insert(contentFilterKeywords)
        .values({ keyword: normalized })
        .onConflictDoNothing()
        .returning({ id: contentFilterKeywords.id });
      if (inserted.length === 0) return false;
      invalidate();
      return true;
    },

    async removeKeyword(keyword: string): Promise<boolean> {
      const normalized = normalize(keyword);
      if (!normalized) return false;
      const removed = await db
        .delete(contentFilterKeywords)
        .where(eq(contentFilterKeywords.keyword, normalized))
        .returning({ id: contentFilterKeywords.id });
      if (removed.length === 0) return false;
      invalidate();
      return true;
    },

    async ignoreKeywords(keywords: string[]): Promise<void> {
      const normalized = keywords.map(normalize).filter(Boolean);
      if (normalized.length === 0) return;
      await db
        .update(contentFilterKeywords)
        .set({ ignored: true })
        .where(inArray(contentFilterKeywords.keyword, normalized));
      invalidate();
    },

    async unignoreKeyword(keyword: string): Promise<void> {
      const normalized = normalize(keyword);
      if (!normalized) return;
      await db
        .update(contentFilterKeywords)
        .set({ ignored: false })
        .where(eq(contentFilterKeywords.keyword, normalized));
      invalidate();
    },

    async recordWarning(
      userId: Snowflake,
      guildId: Snowflake,
      expiresAt: Date,
      now: Date,
    ): Promise<void> {
      await db.transaction(async (tx) => {
        const [existing] = await tx
          .select({ count: warnings.count })
          .from(warnings)
          .where(and(eq(warnings.userId, userId), eq(warnings.guildId, guildId)))
          .limit(1)
          .for("update");
        if (existing) {
          await tx
            .update(warnings)
            .set({ count: existing.count + 1, updatedAt: now })
            .where(and(eq(warnings.userId, userId), eq(warnings.guildId, guildId)));
        } else {
          await tx
            .insert(warnings)
            .values({ userId, guildId, count: 1, updatedAt: now });
        }

        const [affectionRow] = await tx
          .select({ points: affection.points })
          .from(affection)
          .where(eq(affection.userId, userId))
          .limit(1);
        if (affectionRow) {
          await tx
            .update(affection)
            .set({
              points: affectionRow.points + BLACKLIST_AFFECTION_PENALTY,
              updatedAt: now,
            })
            .where(eq(affection.userId, userId));
        } else {
          await tx
            .insert(affection)
            .values({ userId, points: BLACKLIST_AFFECTION_PENALTY });
        }
      });

      // 旧阈值是 1：警告一次立即封禁，并把警告计数清零。
      await addBlacklist(userId, guildId, expiresAt);
      await db
        .update(warnings)
        .set({ count: 0, updatedAt: now })
        .where(and(eq(warnings.userId, userId), eq(warnings.guildId, guildId)));
    },

    async banUser(
      userId: Snowflake,
      guildId: Snowflake,
      expiresAt: Date,
    ): Promise<void> {
      await addBlacklist(userId, guildId, expiresAt);
    },

    async deleteRecentBlocks(userId: Snowflake, count: number): Promise<number> {
      const rows = await db
        .select({ id: conversationBlocks.id })
        .from(conversationBlocks)
        .where(eq(conversationBlocks.discordId, userId))
        .orderBy(desc(conversationBlocks.startTime))
        .limit(count);
      if (rows.length === 0) return 0;
      await db.delete(conversationBlocks).where(
        inArray(
          conversationBlocks.id,
          rows.map((row) => row.id),
        ),
      );
      return rows.length;
    },

    async clearMemberTurns(userId: Snowflake): Promise<void> {
      await db.delete(memberTurns).where(eq(memberTurns.userId, userId));
    },
  };
}
