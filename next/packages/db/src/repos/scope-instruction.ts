import { and, eq } from "drizzle-orm";
import type {
  ScopeInstruction,
  ScopeInstructionRepo,
  ScopeType,
  Snowflake,
} from "@bg/core";
import type { Db } from "../client.ts";
import { scopeInstructions } from "../schema/index.ts";

const rank: Record<ScopeType, number> = {
  global: 0,
  guild: 1,
  channel: 2,
  thread: 3,
};

export function createScopeInstructionRepo(db: Db): ScopeInstructionRepo {
  return {
    async listFor(scopes: {
      guildId?: Snowflake;
      channelIds: Snowflake[];
      threadId?: Snowflake;
    }): Promise<ScopeInstruction[]> {
      const channelIndex = new Map<string, number>();
      scopes.channelIds.forEach((id, index) => {
        if (!channelIndex.has(id)) channelIndex.set(id, index);
      });

      const rows = await db
        .select({
          id: scopeInstructions.id,
          scopeType: scopeInstructions.scopeType,
          scopeId: scopeInstructions.scopeId,
          content: scopeInstructions.content,
          updatedAt: scopeInstructions.updatedAt,
        })
        .from(scopeInstructions)
        .where(eq(scopeInstructions.enabled, true));

      const selected = rows
        .filter((row) => {
          const type = row.scopeType as ScopeType;
          switch (type) {
            case "global":
              return true;
            case "guild":
              return scopes.guildId !== undefined && row.scopeId === scopes.guildId;
            case "channel":
              return channelIndex.has(row.scopeId);
            case "thread":
              return scopes.threadId !== undefined && row.scopeId === scopes.threadId;
            default:
              return false;
          }
        })
        .sort((a, b) => {
          const rankDiff =
            rank[a.scopeType as ScopeType] - rank[b.scopeType as ScopeType];
          if (rankDiff !== 0) return rankDiff;
          if (a.scopeType === "channel") {
            const indexDiff =
              (channelIndex.get(a.scopeId) ?? 0) -
              (channelIndex.get(b.scopeId) ?? 0);
            if (indexDiff !== 0) return indexDiff;
          }
          const timeDiff = a.updatedAt.getTime() - b.updatedAt.getTime();
          return timeDiff !== 0 ? timeDiff : a.id - b.id;
        });

      return selected.map((row) => ({
        scopeType: row.scopeType as ScopeType,
        scopeId: row.scopeId,
        content: row.content,
      }));
    },
  };
}

/** 面板编辑某个作用域的指令；每个作用域只保留一条，空内容即删除。 */
export function createScopeInstructionEditor(db: Db) {
  const where = (scopeType: ScopeType, scopeId: Snowflake) =>
    and(eq(scopeInstructions.scopeType, scopeType), eq(scopeInstructions.scopeId, scopeId));
  return {
    async get(scopeType: ScopeType, scopeId: Snowflake): Promise<string | undefined> {
      const [row] = await db
        .select({ content: scopeInstructions.content })
        .from(scopeInstructions)
        .where(where(scopeType, scopeId))
        .limit(1);
      return row?.content;
    },

    async set(scopeType: ScopeType, scopeId: Snowflake, content: string, updatedBy: Snowflake, now: Date): Promise<void> {
      await db.transaction(async (tx) => {
        await tx.delete(scopeInstructions).where(where(scopeType, scopeId));
        if (content.trim()) {
          await tx
            .insert(scopeInstructions)
            .values({ scopeType, scopeId, content: content.trim(), updatedBy, updatedAt: now });
        }
      });
    },
  };
}

export type ScopeInstructionEditor = ReturnType<typeof createScopeInstructionEditor>;
