import type { OldDataReader, PgSource, Row, SqliteFile } from "../types.ts";

/** 测试用：模拟旧 PG/SQLite 的原始行。 */
export class MemoryReader implements OldDataReader {
  constructor(
    private readonly pg: Partial<Record<PgSource, Row[]>> = {},
    private readonly sqlite: Record<string, Row[]> = {},
  ) {}

  async readPg(source: PgSource): Promise<Row[]> {
    return this.pg[source] ?? [];
  }

  async readSqlite(file: SqliteFile, table: string): Promise<Row[]> {
    return this.sqlite[`${file}/${table}`] ?? [];
  }
}
