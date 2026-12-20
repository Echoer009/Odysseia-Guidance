import type { Db } from "@bg/db";
import { buildDatasets, type Dataset } from "./datasets.ts";
import { scopeInstructionSeed } from "./seed.ts";
import type { OldDataReader } from "./types.ts";
import { verifyDatasets, type Verification } from "./verify.ts";
import { writeDatasets } from "./writer.ts";

export interface EtlOptions {
  only?: string[];
  now?: Date;
}

export interface EtlReport extends Verification {
  written: { table: string; rows: number }[];
}

export async function runEtl(
  reader: OldDataReader,
  db: Db,
  options: EtlOptions = {},
): Promise<EtlReport> {
  const now = options.now ?? new Date();
  const all = await buildDatasets(reader, {
    scopeInstructions: scopeInstructionSeed(now),
  }, now);

  let datasets: Dataset[] = all;
  if (options.only && options.only.length > 0) {
    const wanted = new Set(options.only);
    datasets = all.filter((ds) => wanted.has(ds.key));
    const missing = options.only.filter((key) => !all.some((ds) => ds.key === key));
    if (missing.length > 0) {
      throw new Error(`unknown table(s): ${missing.join(", ")}`);
    }
  }

  await writeDatasets(db, datasets);
  const verification = await verifyDatasets(db, datasets);
  return {
    ...verification,
    written: datasets.map((ds) => ({ table: ds.key, rows: ds.rows.length })),
  };
}
