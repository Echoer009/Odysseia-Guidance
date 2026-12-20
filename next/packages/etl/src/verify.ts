import { sql } from "drizzle-orm";
import { balances, type Db } from "@bg/db";
import type { Dataset } from "./datasets.ts";

export interface TableCheck {
  table: string;
  expected: number;
  actual: number;
  ok: boolean;
}

export interface SumCheck {
  name: string;
  expected: number;
  actual: number;
  ok: boolean;
}

export interface Verification {
  tables: TableCheck[];
  sums: SumCheck[];
  ok: boolean;
}

export async function verifyDatasets(
  db: Db,
  datasets: Dataset[],
): Promise<Verification> {
  const tables: TableCheck[] = [];
  for (const ds of datasets) {
    const rows = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(ds.table);
    const actual = Number(rows[0]?.n ?? 0);
    tables.push({
      table: ds.key,
      expected: ds.rows.length,
      actual,
      ok: actual === ds.rows.length,
    });
  }

  const sums: SumCheck[] = [];
  const balanceDs = datasets.find((d) => d.key === "economy.balances");
  if (balanceDs) {
    const expected = balanceDs.rows.reduce(
      (total, row) => total + Number(row["balance"] ?? 0),
      0,
    );
    const rows = await db
      .select({ total: sql<string>`coalesce(sum(balance), 0)::text` })
      .from(balances);
    const actual = Number(rows[0]?.total ?? 0);
    sums.push({ name: "balances.balance", expected, actual, ok: expected === actual });
  }

  return {
    tables,
    sums,
    ok: tables.every((t) => t.ok) && sums.every((s) => s.ok),
  };
}
