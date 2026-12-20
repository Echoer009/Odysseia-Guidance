import { sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { Db } from "@bg/db";
import type { Dataset } from "./datasets.ts";

const INSERT_BATCH = 500;

async function insertRows(
  db: Db,
  table: PgTable,
  rows: Record<string, unknown>[],
): Promise<void> {
  for (let offset = 0; offset < rows.length; offset += INSERT_BATCH) {
    const batch = rows.slice(offset, offset + INSERT_BATCH);
    await db.insert(table).values(batch as never);
  }
}

/**
 * 所有目标表先清空再写，整体一个事务：重复执行得到同一份数据。
 * 清空顺序与建档顺序相反，避免外键（chunks→documents、inventory→shop_items）报错。
 */
export async function writeDatasets(db: Db, datasets: Dataset[]): Promise<void> {
  await db.transaction(async (tx) => {
    for (const ds of [...datasets].reverse()) {
      await tx.delete(ds.table);
    }
    for (const ds of datasets) {
      await insertRows(tx as unknown as Db, ds.table, ds.rows);
    }
    for (const ds of datasets) {
      if (!ds.sequence || ds.rows.length === 0) continue;
      await tx.execute(
        sql.raw(
          `select setval(pg_get_serial_sequence('${ds.qualified}', 'id'), greatest((select coalesce(max(id), 1) from ${ds.qualified}), 1))`,
        ),
      );
    }
  });
}
