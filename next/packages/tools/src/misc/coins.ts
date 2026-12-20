import { and, eq, gt } from "drizzle-orm";
import type { Db } from "@bg/db";
import type { Snowflake } from "@bg/core";
import { balances, blacklists, transactions } from "@bg/db";
import { beijingDate } from "./shared.ts";

export const RED_ENVELOPE_MIN_AMOUNT = 500;
export const RED_ENVELOPE_MAX_AMOUNT = 1000;

export async function getBalance(db: Db, userId: Snowflake): Promise<number> {
  const rows = await db
    .select({ balance: balances.balance })
    .from(balances)
    .where(eq(balances.userId, userId))
    .limit(1);
  return rows[0]?.balance ?? 0;
}

/** 旧 CoinService.add_coins：事务内锁余额并写流水。 */
export async function addCoins(
  db: Db,
  userId: Snowflake,
  amount: number,
  reason: string,
): Promise<number> {
  if (amount <= 0) throw new Error("增加的金额必须为正数");
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ balance: balances.balance })
      .from(balances)
      .where(eq(balances.userId, userId))
      .limit(1)
      .for("update");
    const newBalance = (row?.balance ?? 0) + amount;
    if (row) {
      await tx
        .update(balances)
        .set({ balance: newBalance, updatedAt: new Date() })
        .where(eq(balances.userId, userId));
    } else {
      await tx.insert(balances).values({ userId, balance: newBalance });
    }
    await tx.insert(transactions).values({ userId, amount, reason });
    return newBalance;
  });
}

/** 旧 CoinService.remove_coins：余额不足返回 undefined（业务结果，不是异常）。 */
export async function removeCoins(
  db: Db,
  userId: Snowflake,
  amount: number,
  reason: string,
): Promise<number | undefined> {
  if (amount <= 0) throw new Error("扣除的金额必须为正数");
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ balance: balances.balance })
      .from(balances)
      .where(eq(balances.userId, userId))
      .limit(1)
      .for("update");
    if (!row || row.balance < amount) return undefined;
    const newBalance = row.balance - amount;
    await tx
      .update(balances)
      .set({ balance: newBalance, updatedAt: new Date() })
      .where(eq(balances.userId, userId));
    await tx.insert(transactions).values({ userId, amount: -amount, reason });
    return newBalance;
  });
}

export async function getLastRedEnvelopeDate(
  db: Db,
  userId: Snowflake,
): Promise<string | undefined> {
  const rows = await db
    .select({ date: balances.lastRedEnvelopeDate })
    .from(balances)
    .where(eq(balances.userId, userId))
    .limit(1);
  return rows[0]?.date ?? undefined;
}

export async function setLastRedEnvelopeDate(
  db: Db,
  userId: Snowflake,
  date: string,
): Promise<void> {
  await db
    .insert(balances)
    .values({ userId, lastRedEnvelopeDate: date })
    .onConflictDoUpdate({
      target: balances.userId,
      set: { lastRedEnvelopeDate: date, updatedAt: new Date() },
    });
}

/**
 * 领取红包：余额行加锁后同时校验日期、加钱、写流水，避免并发点两次领到两份。
 * 返回 undefined 表示今天已经领过。
 */
export async function claimRedEnvelope(
  db: Db,
  userId: Snowflake,
  now: Date,
  random: () => number = Math.random,
): Promise<number | undefined> {
  const today = beijingDate(now);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        balance: balances.balance,
        lastDate: balances.lastRedEnvelopeDate,
      })
      .from(balances)
      .where(eq(balances.userId, userId))
      .limit(1)
      .for("update");
    if (row?.lastDate === today) return undefined;

    const span = RED_ENVELOPE_MAX_AMOUNT - RED_ENVELOPE_MIN_AMOUNT + 1;
    const amount = Math.min(
      RED_ENVELOPE_MAX_AMOUNT,
      RED_ENVELOPE_MIN_AMOUNT + Math.floor(random() * span),
    );
    const newBalance = (row?.balance ?? 0) + amount;
    if (row) {
      await tx
        .update(balances)
        .set({
          balance: newBalance,
          lastRedEnvelopeDate: today,
          updatedAt: new Date(),
        })
        .where(eq(balances.userId, userId));
    } else {
      await tx.insert(balances).values({
        userId,
        balance: newBalance,
        lastRedEnvelopeDate: today,
      });
    }
    await tx
      .insert(transactions)
      .values({ userId, amount, reason: "春节红包奖励" });
    return amount;
  });
}

/** 旧 issue_user_warning 的“已在黑名单则跳过”判断。 */
export async function hasActiveGuildBlacklist(
  db: Db,
  userId: Snowflake,
  guildId: Snowflake,
  now: Date,
): Promise<boolean> {
  const rows = await db
    .select({ id: blacklists.id })
    .from(blacklists)
    .where(
      and(
        eq(blacklists.userId, userId),
        eq(blacklists.guildId, guildId),
        gt(blacklists.expiresAt, now),
      ),
    )
    .limit(1);
  return rows.length > 0;
}
