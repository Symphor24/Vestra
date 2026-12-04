import { connect, type Db } from "./db.ts";
import type { z } from "zod";
import { DbEnv, loadEnv } from "./env.ts";

type Job = "analyze" | "generate-combos" | "ingest-results" | "ingest-markets";

/** `--day=YYYY-MM-DD` on the command line, to run a job for another day than tomorrow (e.g. today). */
export function dayArg(argv = process.argv): string | undefined {
  const raw = argv.find((a) => a.startsWith("--day="))?.slice("--day=".length);
  if (raw === undefined) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(Date.parse(raw))) throw new Error(`--day invalide : ${raw} (attendu AAAA-MM-JJ)`);
  return raw;
}

/** Logs a job in sync_runs (running → ok | error) around `fn`. */
export async function withSyncRun<T>(db: Db, job: Job, fn: () => Promise<{ items: number; result: T; credits?: number; error?: string }>): Promise<T> {
  const [{ id }] = (await db.query<{ id: number }>("insert into public.sync_runs (job) values ($1) returning id", [job])).rows;
  try {
    const { items, result, credits = 0, error } = await fn();
    if (error) { // the run failed but did spend quota: keep both on record
      await db.query("update public.sync_runs set finished_at = now(), status = 'error', error = $2, items_written = $3, credits_used = $4 where id = $1", [id, error, items, credits]);
      throw new Error(error);
    }
    await db.query("update public.sync_runs set finished_at = now(), status = 'ok', items_written = $2, credits_used = $3 where id = $1", [id, items, credits]);
    return result;
  } catch (e) {
    await db.query("update public.sync_runs set finished_at = now(), status = 'error', error = $2 where id = $1", [id, (e as Error).message]);
    throw e;
  }
}

/** Entry point shared by the DB-only scripts: env check, connection, logging, exit code. */
export async function main<T, S extends typeof DbEnv = typeof DbEnv>(
  job: Job,
  fn: (db: Db, now: Date, env: z.infer<S>) => Promise<{ items: number; result: T }>,
  schema: S = DbEnv as S,
) {
  let env: z.infer<S>;
  try {
    env = loadEnv(schema);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
  const db = connect(env.DATABASE_URL);
  try {
    console.log(JSON.stringify(await withSyncRun(db, job, () => fn(db, new Date(), env)), null, 2));
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  } finally {
    await db.close();
  }
}
