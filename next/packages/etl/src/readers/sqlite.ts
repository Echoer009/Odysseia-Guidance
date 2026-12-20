import { Database } from "bun:sqlite";
import { join } from "node:path";
import type { OldDataReader, PgSource, Row, SqliteFile } from "../types.ts";

export class SqliteReader {
  private readonly databases = new Map<SqliteFile, Database>();

  constructor(private readonly dir: string) {}

  private database(file: SqliteFile): Database {
    let db = this.databases.get(file);
    if (!db) {
      db = new Database(join(this.dir, file), {
        readonly: true,
        // Discord snowflake 超过 2^53；默认 number 会悄悄改掉末位。
        safeIntegers: true,
      } as unknown as ConstructorParameters<typeof Database>[1]);
      this.databases.set(file, db);
    }
    return db;
  }

  readSqlite(file: SqliteFile, table: string): Row[] {
    return this.database(file).prepare(`select * from "${table}"`).all() as Row[];
  }

  close(): void {
    for (const db of this.databases.values()) db.close();
    this.databases.clear();
  }
}

/** main 用：PG + SQLite 两个只读源合成一个 OldDataReader。 */
export class CombinedReader implements OldDataReader {
  constructor(
    private readonly pg: OldDataReader,
    private readonly sqlite: SqliteReader,
  ) {}

  readPg(source: PgSource): Promise<Row[]> {
    return this.pg.readPg(source);
  }

  async readSqlite(file: SqliteFile, table: string): Promise<Row[]> {
    return this.sqlite.readSqlite(file, table);
  }
}
