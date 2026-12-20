import { and, eq, gte, lt, sql } from "drizzle-orm";
import type { CooldownPolicy, CooldownRepo, Snowflake } from "@bg/core";
import type { Db } from "../client.ts";
import { cooldownEvents, cooldownState } from "../schema/index.ts";

export function createCooldownRepo(db: Db): CooldownRepo {
  return {
    async tryAcquire(
      userId: Snowflake,
      channelId: Snowflake,
      policy: CooldownPolicy,
      now: Date,
    ): Promise<boolean> {
      return db.transaction(async (tx) => {
        // 先拿事务级 advisory lock：同一用户在同一频道串行化，
        // 否则“读计数 → 插入”在并发下会一起通过。
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${userId}), hashtext(${channelId}))`,
        );

        const frequency =
          policy.durationSeconds !== undefined &&
          policy.durationSeconds > 0 &&
          policy.limit !== undefined &&
          policy.limit > 0;

        if (frequency) {
          const windowStart = new Date(
            now.getTime() - policy.durationSeconds! * 1000,
          );
          // 窗口外的记录不会再参与计数，顺手删掉，避免表无限增长。
          await tx
            .delete(cooldownEvents)
            .where(
              and(
                eq(cooldownEvents.userId, userId),
                eq(cooldownEvents.channelId, channelId),
                lt(cooldownEvents.occurredAt, windowStart),
              ),
            );
          const counted = await tx
            .select({ n: sql<number>`count(*)::int` })
            .from(cooldownEvents)
            .where(
              and(
                eq(cooldownEvents.userId, userId),
                eq(cooldownEvents.channelId, channelId),
                gte(cooldownEvents.occurredAt, windowStart),
              ),
            );
          if (Number(counted[0]?.n ?? 0) >= policy.limit!) return false;

          await tx
            .insert(cooldownEvents)
            .values({ userId, channelId, occurredAt: now });
        } else if (policy.seconds !== undefined && policy.seconds > 0) {
          const rows = await tx
            .select({ lastMessageAt: cooldownState.lastMessageAt })
            .from(cooldownState)
            .where(
              and(
                eq(cooldownState.userId, userId),
                eq(cooldownState.channelId, channelId),
              ),
            )
            .limit(1);
          const last = rows[0]?.lastMessageAt;
          if (last && now.getTime() < last.getTime() + policy.seconds * 1000) {
            return false;
          }
        }

        // 旧实现即使用频率模式也会刷新固定 CD 的时间戳，方便切换策略。
        await tx
          .insert(cooldownState)
          .values({ userId, channelId, lastMessageAt: now })
          .onConflictDoUpdate({
            target: [cooldownState.userId, cooldownState.channelId],
            set: { lastMessageAt: now },
          });
        return true;
      });
    },
  };
}
