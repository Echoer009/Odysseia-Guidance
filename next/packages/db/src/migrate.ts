import { readFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

// 生产建表/升级：扩展 → drizzle 迁移 → ParadeDB BM25 索引（pglite 跑不了，所以不在 drizzle 迁移里）。
// 三步都可重复执行。
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL 未设置");

const root = join(import.meta.dir, "..");
const client = postgres(url, { max: 1, onnotice: () => {} });
try {
  await client.unsafe(readFileSync(join(root, "sql", "init.sql"), "utf8"));
  await migrate(drizzle(client), { migrationsFolder: join(root, "drizzle") });
  await client.unsafe(readFileSync(join(root, "sql", "paradedb.sql"), "utf8"));
  console.log("数据库迁移完成");
} finally {
  await client.end();
}
