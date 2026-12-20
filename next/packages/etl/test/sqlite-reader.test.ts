import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "bun:test";
import { SqliteReader } from "../src/readers/sqlite.ts";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("SQLite reader", () => {
  it("keeps Discord snowflakes exact by reading integers as bigint", () => {
    dir = mkdtempSync(join(tmpdir(), "bg-etl-"));
    const path = join(dir, "chat.db");
    const writer = new Database(path);
    writer.exec("create table t (user_id integer, channel_id integer)");
    writer.exec("insert into t values (1446345993070186589, 1050307680025198692)");
    writer.close();

    const rows = new SqliteReader(dir).readSqlite("chat.db", "t");
    expect(String(rows[0]!["user_id"])).toBe("1446345993070186589");
    expect(String(rows[0]!["channel_id"])).toBe("1050307680025198692");
  });
});
