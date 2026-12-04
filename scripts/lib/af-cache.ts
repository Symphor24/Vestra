import type { Db } from "./db.ts";

/** API-Football answers kept for the day (UTC) in af_cache: reruns, retries and other jobs get them for free. */
export async function cachedForDay<T>(db: Db, key: string, now: Date, fetch: () => Promise<T>): Promise<T> {
  const day = now.toISOString().slice(0, 10);
  const hit = (await db.query<{ payload: T }>("select payload from public.af_cache where key = $1 and fetched_on = $2::date", [key, day])).rows[0];
  if (hit) return hit.payload;
  const payload = await fetch();
  await db.query(
    `insert into public.af_cache (key, fetched_on, payload) values ($1, $2::date, $3::text::jsonb)
     on conflict (key) do update set fetched_on = excluded.fetched_on, payload = excluded.payload`,
    [key, day, JSON.stringify(payload)],
  );
  return payload;
}
