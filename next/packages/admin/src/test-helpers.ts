import { eq } from "drizzle-orm";
import { UserError } from "@bg/core";
import { balances, transactions, type Db } from "@bg/db";
import type { SubmissionEconomy } from "./economy.ts";

export const testVector = Array.from({ length: 1024 }, (_, index) =>
  index === 0 ? 1 : 0,
);

export const testEmbedder = {
  embed: async (texts: string[]) => texts.map(() => testVector),
};

export interface EconomyRecorder {
  economy: SubmissionEconomy;
  charges: { userId: string; amount: number; reason: string }[];
  refunds: { userId: string; amount: number; reason: string }[];
}

export function createTestEconomy(db: Db): EconomyRecorder {
  const charges: EconomyRecorder["charges"] = [];
  const refunds: EconomyRecorder["refunds"] = [];
  const economy: SubmissionEconomy = {
    async charge(userId, amount, reason, now) {
      charges.push({ userId, amount, reason });
      await db.transaction(async (tx) => {
        const [row] = await tx
          .select({ balance: balances.balance })
          .from(balances)
          .where(eq(balances.userId, userId))
          .limit(1)
          .for("update");
        if (!row || row.balance < amount) throw new UserError("余额不足。");
        await tx
          .update(balances)
          .set({ balance: row.balance - amount, updatedAt: now })
          .where(eq(balances.userId, userId));
        await tx.insert(transactions).values({
          userId,
          amount: -amount,
          reason,
          timestamp: now,
        });
      });
    },
    async refund(userId, amount, reason, now) {
      refunds.push({ userId, amount, reason });
      await db.transaction(async (tx) => {
        const [row] = await tx
          .select({ balance: balances.balance })
          .from(balances)
          .where(eq(balances.userId, userId))
          .limit(1)
          .for("update");
        if (row) {
          await tx
            .update(balances)
            .set({ balance: row.balance + amount, updatedAt: now })
            .where(eq(balances.userId, userId));
        } else {
          await tx
            .insert(balances)
            .values({ userId, balance: amount, updatedAt: now });
        }
        await tx.insert(transactions).values({
          userId,
          amount,
          reason,
          timestamp: now,
        });
      });
    },
  };
  return { economy, charges, refunds };
}
