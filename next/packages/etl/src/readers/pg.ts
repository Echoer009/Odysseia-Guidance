import postgres from "postgres";
import type { OldDataReader, PgSource, Row, SqliteFile } from "../types.ts";

/** 生产读取旧 PG：只读 SQL，绝不写。 */
export class PgReader implements OldDataReader {
  private readonly sql;

  constructor(url: string) {
    this.sql = postgres(url, { max: 5, onnotice: () => {} });
  }

  async readPg(source: PgSource): Promise<Row[]> {
    // 旧库有名为 user 的 schema，是保留字，必须加引号。
    const [schema, table] = source.split(".");
    return (await this.sql.unsafe(`select * from "${schema}"."${table}"`)) as Row[];
  }

  async readSqlite(_file: SqliteFile, _table: string): Promise<Row[]> {
    throw new Error("PgReader 不读 SQLite");
  }

  async close(): Promise<void> {
    await this.sql.end();
  }
}
