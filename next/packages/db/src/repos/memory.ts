import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { toVectorLiteral, type Embedder, type Snowflake } from "@bg/core";
import type { Db } from "../client.ts";
import {
  conversationBlocks,
  documents,
  memberTurns,
} from "../schema/index.ts";
import { createSettingsRepo } from "./settings.ts";

/** 旧 CONVERSATION_MEMORY_CONFIG 里新系统会读的字段。 */
interface ConversationMemoryConfig {
  enabled: boolean;
  block_size: number;
  max_blocks_per_user: number;
}

const DEFAULT_CONFIG: ConversationMemoryConfig = {
  enabled: true,
  block_size: 10,
  max_blocks_per_user: 100,
};

const CONFIG_OVERRIDE_KEY = "rag.conversation_memory.config";

/** 旧 conversation_block_service._format_conversation_text。 */
function formatConversationText(
  turns: { role: string; text: string }[],
  botName: string,
  normalizeEmojis: (text: string) => string,
): string {
  return turns
    .map((turn) => {
      // 旧 _clean_discord_emojis = 表情归一化 + 空白折叠。
      const text = normalizeEmojis(turn.text).replace(/\s+/g, " ").trim();
      return turn.role === "user" ? `用户: ${text}` : `${botName}: ${text}`;
    })
    .join("\n");
}

export interface MemoryWriter {
  record(
    userId: Snowflake,
    userText: string,
    replyText: string,
    now: Date,
  ): Promise<void>;
}

/**
 * 只有有社区名片的用户才有个人记忆：写入的两轮对话攒满 block_size 后
 * 转成一个带向量的对话块，供 RAG 检索。
 */
export function createMemoryWriter(deps: {
  db: Db;
  embedder: Embedder;
  botName: string;
  /** agent 的 normalizeEmojisForModel；块文本与模型看到的表情写法一致，检索才对得上 */
  normalizeEmojis: (text: string) => string;
}): MemoryWriter {
  const { db, embedder } = deps;
  const settings = createSettingsRepo(db);

  return {
    async record(userId, userText, replyText, now): Promise<void> {
      const override =
        await settings.getOverride<Partial<ConversationMemoryConfig>>(
          CONFIG_OVERRIDE_KEY,
        );
      const config = { ...DEFAULT_CONFIG, ...override };
      if (!config.enabled) return;

      const card = await db
        .select({ id: documents.id })
        .from(documents)
        .where(
          and(eq(documents.kind, "member"), eq(documents.authorId, userId)),
        )
        .limit(1);
      if (card.length === 0) return;

      await db.insert(memberTurns).values([
        { userId, role: "user", text: userText, createdAt: now },
        { userId, role: "assistant", text: replyText, createdAt: now },
      ]);

      // 取最早的一批：超过阈值时先切旧对话，保留最新的未成块轮次。
      const turns = await db
        .select({
          id: memberTurns.id,
          role: memberTurns.role,
          text: memberTurns.text,
          createdAt: memberTurns.createdAt,
        })
        .from(memberTurns)
        .where(eq(memberTurns.userId, userId))
        .orderBy(asc(memberTurns.id))
        .limit(config.block_size);
      if (turns.length < config.block_size) return;

      const conversationText = formatConversationText(turns, deps.botName, deps.normalizeEmojis);
      // 向量化放在锁外，避免慢请求长期占着事务锁。
      const vector = (await embedder.embed([conversationText]))[0]!;
      const ids = turns.map((turn) => turn.id);
      const startTime = turns[0]!.createdAt;
      const endTime = turns[turns.length - 1]!.createdAt;

      await db.transaction(async (tx) => {
        // 同一用户串行化：并发两条回复不能把同一批 turns 各切一次。
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${userId}))`,
        );
        // 锁内复核：这批 turn 若已被另一个事务切走，本次放弃。
        const stillThere = await tx
          .select({ id: memberTurns.id })
          .from(memberTurns)
          .where(
            and(
              eq(memberTurns.userId, userId),
              inArray(memberTurns.id, ids),
            ),
          );
        if (stillThere.length !== ids.length) return;

        await tx.insert(conversationBlocks).values({
          discordId: userId,
          conversationText,
          startTime,
          endTime,
          messageCount: ids.length,
          embedding: toVectorLiteral(vector),
        });
        await tx.delete(memberTurns).where(inArray(memberTurns.id, ids));

        await tx.execute(sql`
          delete from chat.conversation_blocks
          where discord_id = ${userId}
            and id not in (
              select id from chat.conversation_blocks
              where discord_id = ${userId}
              order by start_time desc, id desc
              limit ${config.max_blocks_per_user}
            )
        `);
      });
    },
  };
}
