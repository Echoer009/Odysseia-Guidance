import { sql, type SQL } from "drizzle-orm";
import type { Db } from "@bg/db";

export type LexicalTable = "chunks" | "conversation_blocks";

export interface LexicalHit {
  id: number;
  score: number;
}

/**
 * 词法检索只依赖「表 + 文本列 + 过滤条件」三样东西：
 * 生产用 pg_search（BM25），pglite 测试用 ILIKE 计数，调用方不用关心实现。
 */
export interface LexicalSearch {
  search(
    table: LexicalTable,
    query: string,
    filter: SQL | undefined,
    limit: number,
  ): Promise<LexicalHit[]>;
}

const TABLES: Record<LexicalTable, { relation: string; textColumn: string }> = {
  chunks: { relation: "knowledge.chunks", textColumn: "text" },
  conversation_blocks: {
    relation: "chat.conversation_blocks",
    textColumn: "conversation_text",
  },
};

type RawRow = { id: number | string; score: number | string };

/** postgres-js 的 execute 直接返回数组，pglite 返回 { rows }；两种驱动都要能跑。 */
function rowsOf(result: unknown): RawRow[] {
  if (Array.isArray(result)) return result as RawRow[];
  if (result && typeof result === "object") {
    if ("rows" in result && Array.isArray(result.rows)) return result.rows as RawRow[];
    if (Symbol.iterator in result) return [...(result as Iterable<RawRow>)];
  }
  return [];
}

/** 旧知识库/论坛搜索会先清掉 pg_search 解析不了的特殊符号。 */
export function cleanFtsQuery(query: string): string {
  return query.replace(/[^\w\s\u4e00-\u9fff]/g, " ").trim();
}

/** 生产实现：ParadeDB pg_search 的 @@@ 与 paradedb.score(id)。 */
export function createParadeLexical(db: Db): LexicalSearch {
  return {
    async search(table, query, filter, limit) {
      const target = TABLES[table];
      const cleaned = cleanFtsQuery(query);
      if (!cleaned) return [];
      const where = filter
        ? sql`(${sql.raw(target.textColumn)} @@@ ${cleaned}) and (${filter})`
        : sql`${sql.raw(target.textColumn)} @@@ ${cleaned}`;
      const result = await db.execute(sql`
        select id, paradedb.score(id) as score
        from ${sql.raw(target.relation)}
        where ${where}
        order by score desc
        limit ${limit}
      `);
      return rowsOf(result).map((row) => ({ id: Number(row.id), score: Number(row.score) }));
    },
  };
}

/**
 * 测试/无 pg_search 环境：按空白分词后统计 ILIKE 命中词数。
 * 分数只用于排序，和 BM25 的具体数值无关。
 */
export function createIlikeLexical(db: Db): LexicalSearch {
  return {
    async search(table, query, filter, limit) {
      const target = TABLES[table];
      const terms = query.trim().split(/\s+/).filter(Boolean);
      if (terms.length === 0) return [];
      const column = sql.raw(target.textColumn);
      const matches = terms.map((term) => sql`${column} ilike ${`%${term}%`}`);
      const scoreParts = terms.map(
        (term) => sql`(case when ${column} ilike ${`%${term}%`} then 1 else 0 end)`,
      );
      const where = sql.join(
        filter ? [sql`(${sql.join(matches, sql` or `)})`, filter] : [sql`(${sql.join(matches, sql` or `)})`],
        sql` and `,
      );
      const result = await db.execute(sql`
        select id, (${sql.join(scoreParts, sql` + `)}) as score
        from ${sql.raw(target.relation)}
        where ${where}
        order by score desc, id asc
        limit ${limit}
      `);
      return rowsOf(result).map((row) => ({ id: Number(row.id), score: Number(row.score) }));
    },
  };
}
