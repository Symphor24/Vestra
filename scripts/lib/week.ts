import { MIN_CONFIDENCE } from "../../src/lib/combos/confidence.ts";
import { RULES } from "../../src/lib/combos/generate.ts";
import { generateWeek, WEEK_DAYS, type Selection } from "../../src/lib/combos/tiers.ts";
import type { ApiFootball } from "./api-football.ts";
import { GENERATION_HOUR_UTC, insertDay } from "./combos.ts";
import type { Db } from "./db.ts";
import { enrichSelections } from "./enrich.ts";
import { afRequestsLeft, ingestMarkets } from "./markets-ingest.ts";
import { loadSelections } from "./selections.ts";

/** Monday (UTC): the week runs Tuesday to Monday, like the daily tickets it starts tomorrow. */
export const WEEK_START_DAY = 1;

export interface WeekResult {
  day: string;
  created: number;
  skipped: "not-monday" | "before-13h" | "already-generated" | null;
  matches?: number;
  requests?: number;
  errors?: string[];
}

const DAY_MS = 86_400_000;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/**
 * The week's tickets (~10 to ~2 000, 14 legs at most), once a week. Prices the next WEEK_DAYS days
 * (tomorrow is already priced by the pipeline) and scores every leg like the day's tickets (see generateWeek).
 * Market prices alone: the season model blend did not help in the backtest.
 */
export async function generateWeekTickets(db: Db, af: ApiFootball, now: Date, force = false): Promise<WeekResult> {
  const generated = async (d: string) => (await db.query("select 1 from public.tickets where match_day = $1::date and kind = 'week' limit 1", [d])).rows.length > 0;
  // GitHub can drop Monday's afternoon runs: a week they left without tickets is caught up Tuesday morning, starting today.
  const catchUp = !force && now.getUTCDay() === (WEEK_START_DAY + 1) % 7 && now.getUTCHours() < GENERATION_HOUR_UTC && !(await generated(isoDay(now.getTime())));
  const start = now.getTime() - (catchUp ? DAY_MS : 0);
  const day = isoDay(start + DAY_MS);
  if (!force && !catchUp && now.getUTCDay() !== WEEK_START_DAY) return { day, created: 0, skipped: "not-monday" };
  if (!force && !catchUp && now.getUTCHours() < GENERATION_HOUR_UTC) return { day, created: 0, skipped: "before-13h" };
  if (await generated(day)) return { day, created: 0, skipped: "already-generated" };

  const out: WeekResult = { day, created: 0, skipped: null, requests: 0, errors: [] };
  const days = Array.from({ length: WEEK_DAYS }, (_, i) => isoDay(start + (i + 1) * DAY_MS));
  for (const d of days.slice(1)) {
    const r = await ingestMarkets(db, af, now, undefined, d);
    out.requests! += r.requests;
    out.errors!.push(...r.errors);
  }

  const notBefore = new Date(now.getTime() + RULES.minMinutesBeforeKickoff * 60_000);
  const selections: Selection[] = [];
  for (const d of days) selections.push(...(await loadSelections(db, d, undefined, notBefore)));
  out.matches = new Set(selections.map((s) => s.matchId)).size;
  const scored = await enrichSelections(db, af, selections, now, await afRequestsLeft(db, now));
  out.requests! += scored.requests;
  out.errors!.push(...scored.errors);

  const tickets = generateWeek(scored.selections, MIN_CONFIDENCE);
  if (tickets.length) out.created = await insertDay(db, tickets, day, now, undefined, "week");
  return out;
}
