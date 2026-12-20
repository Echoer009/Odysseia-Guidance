import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { drizzle as drizzlePg } from "drizzle-orm/postgres-js";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import postgres from "postgres";
import { schema } from "./schema/index.ts";

/**
 * 仓储统一接受的数据库句柄。postgres-js 与 pglite 两个驱动都实现 PgDatabase，
 * 这样同一份仓储代码不用为测试再写一遍。
 */
export type Db = PgDatabase<any, typeof schema, any>;

/** createDb 建出的连接池；closeDb 按 db 找回它，不必依赖驱动私有字段。 */
const pools = new WeakMap<Db, postgres.Sql>();

export function createDb(url: string): Db {
  const client = postgres(url, { max: 10 });
  const db = drizzlePg(client, { schema }) as unknown as Db;
  pools.set(db, client);
  return db;
}

/** 关闭 createDb 的连接池；一次性脚本（ETL）结束时用，否则进程不会退出。 */
export async function closeDb(db: Db): Promise<void> {
  await pools.get(db)?.end();
}

const drizzleDir = join(import.meta.dir, "..", "drizzle");

function loadMigrationStatements(): string[] {
  const files = readdirSync(drizzleDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  return files.flatMap((file) => {
    const sqlText = readFileSync(join(drizzleDir, file), "utf8");
    return sqlText
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean);
  });
}

let migrations: string[] | undefined;

/** 内存 Postgres，执行 migrations 后返回与生产同构的 Db。 */
export async function createTestDb(): Promise<Db> {
  const client = new PGlite({ extensions: { vector } });
  await client.exec("create extension if not exists vector");
  migrations ??= loadMigrationStatements();
  for (const statement of migrations) {
    await client.exec(statement);
  }
  return drizzlePglite(client, { schema }) as unknown as Db;
}

/** 关闭测试库；测试结束清理用。 */
export async function closeTestDb(db: Db): Promise<void> {
  await (db as unknown as { $client: PGlite }).$client.close();
}

export { sql };
