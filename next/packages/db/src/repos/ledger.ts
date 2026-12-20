import { eq, sql } from "drizzle-orm";
import type { Snowflake } from "@bg/core";
import type { Db } from "../client.ts";
import { balances, transactions } from "../schema/index.ts";

export type DbTx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * 事务级用户锁。同一用户的余额、打工、投喂等读-判断-写都先拿它，
 * 余额行还不存在时也能互斥。
 */
export async function lockUser(tx: DbTx, userId: Snowflake): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${userId}))`);
}

export async function readBalance(tx: DbTx | Db, userId: Snowflake): Promise<number> {
  const [row] = await tx
    .select({ balance: balances.balance })
    .from(balances)
    .where(eq(balances.userId, userId))
    .limit(1);
  return row?.balance ?? 0;
}

/** 余额加 delta 并记一条流水；不做余额校验，调用方在 lockUser 后自行判断。 */
export async function postBalance(
  tx: DbTx,
  userId: Snowflake,
  delta: number,
  reason: string,
  now: Date,
): Promise<{ balance: number; transactionId: number }> {
  const [row] = await tx
    .insert(balances)
    .values({ userId, balance: delta, updatedAt: now })
    .onConflictDoUpdate({
      target: balances.userId,
      set: { balance: sql`${balances.balance} + ${delta}`, updatedAt: now },
    })
    .returning({ balance: balances.balance });
  const [entry] = await tx
    .insert(transactions)
    .values({ userId, amount: delta, reason, timestamp: now })
    .returning({ id: transactions.id });
  return { balance: row!.balance, transactionId: entry!.id };
}
