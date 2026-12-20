import { closeDb, createDb } from "@bg/db";
import { runEtl } from "./run.ts";
import { PgReader } from "./readers/pg.ts";
import { CombinedReader, SqliteReader } from "./readers/sqlite.ts";

interface Args {
  oldPg: string;
  sqliteDir: string;
  newPg: string;
  only: string[];
}

function parseArgs(argv: string[]): Args {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    if (eq !== -1) {
      values.set(arg.slice(2, eq), arg.slice(eq + 1));
    } else {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        throw new Error(`missing value for ${arg}`);
      }
      values.set(arg.slice(2), next);
      i += 1;
    }
  }

  const required = (name: string): string => {
    const value = values.get(name);
    if (!value) throw new Error(`--${name} is required`);
    return value;
  };

  return {
    oldPg: required("old-pg"),
    sqliteDir: required("sqlite-dir"),
    newPg: required("new-pg"),
    only: (values.get("only") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const pgReader = new PgReader(args.oldPg);
  const sqliteReader = new SqliteReader(args.sqliteDir);
  const reader = new CombinedReader(pgReader, sqliteReader);
  const db = createDb(args.newPg);

  try {
    const report = await runEtl(reader, db, {
      only: args.only,
    });
    for (const table of report.tables) {
      console.log(
        `${table.ok ? "ok  " : "FAIL"} ${table.table}: ${table.actual}/${table.expected}`,
      );
    }
    for (const sum of report.sums) {
      console.log(
        `${sum.ok ? "ok  " : "FAIL"} ${sum.name}: ${sum.actual}/${sum.expected}`,
      );
    }
    if (!report.ok) process.exitCode = 1;
  } finally {
    await pgReader.close();
    sqliteReader.close();
    await closeDb(db);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
