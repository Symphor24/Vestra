import { generateDay, TIERS, type Selection, type TierTicket } from "../../src/lib/combos/tiers.ts";
import { METHODOLOGY_VERSION, RULES } from "../../src/lib/combos/generate.ts";
import { BIG_TIER_STEPS, MIN_CONFIDENCE, STRICT_MAX_TIER } from "../../src/lib/combos/confidence.ts";
import { toResults, type Result } from "../../src/lib/stats.ts";
import type { ApiFootball } from "./api-football.ts";
import type { Db } from "./db.ts";
import { enrichSelections } from "./enrich.ts";
import { afRequestsLeft } from "./markets-ingest.ts";
import type { FetchFdSeason } from "./football-data.ts";
import { loadSelections } from "./selections.ts";

export interface CombosResult {
  day: string;
  created: number;
  skipped: "before-13h" | "already-generated" | null;
  /** Leagues whose season could not be fetched: their legs use market probabilities only. */
  statsErrors?: string[];
  /** API-Football calls spent on the confidence score, matches looked at closely, and what failed. */
  requests?: number;
  shortlisted?: number;
  enrichErrors?: string[];
}

const GENERATION_HOUR_UTC = 13;

/**
 * Tomorrow's tickets, built once from the day's markets (and season stats if given) and never touched again.
 * With `af`, every leg is scored first and only legs at MIN_CONFIDENCE or above are used.
 * `forDay` is a manual catch-up: the 13:00 rule only paces the automatic run for tomorrow, and the tiers
 * still missing that day are added next to the existing tickets.
 */
export async function generateCombos(db: Db, now: Date, fetchSeason?: FetchFdSeason, af?: ApiFootball, forDay?: string): Promise<CombosResult> {
  const day = forDay ?? new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10);
  if (!forDay && now.getUTCHours() < GENERATION_HOUR_UTC) return { day, created: 0, skipped: "before-13h" };
  // A manual run for an explicit day adds the tiers still missing; existing tickets are never touched (on conflict).
  const existing = await db.query("select 1 from public.tickets where match_day = $1::date limit 1", [day]);
  if (existing.rows.length && !forDay) return { day, created: 0, skipped: "already-generated" };

  const { seasons, statsErrors } = fetchSeason ? await loadSeasons(db, fetchSeason) : { seasons: undefined, statsErrors: undefined };
  // Matches about to start (or started: the day can be today) cannot be checked before placing.
  const selections = await loadSelections(db, day, seasons, new Date(now.getTime() + RULES.minMinutesBeforeKickoff * 60_000));
  let enrich: Pick<CombosResult, "requests" | "shortlisted" | "enrichErrors"> = {};
  let tickets: TierTicket[];
  if (af) {
    const r = await enrichSelections(db, af, selections, now, await afRequestsLeft(db, now));
    enrich = { requests: r.requests, shortlisted: r.shortlisted, enrichErrors: r.errors };
    tickets = scoredTickets(r.selections);
  } else tickets = generateDay(selections);
  if (!tickets.length) return { day, created: 0, skipped: null, statsErrors, ...enrich };
  const created = await insertDay(db, tickets, day, now);
  return { day, created, skipped: created ? null : "already-generated", statsErrors, ...enrich };
}

/**
 * Tiers up to STRICT_MAX_TIER only use legs at MIN_CONFIDENCE or above. Each bigger tier takes the first
 * step of BIG_TIER_STEPS that reaches it, so it always exists when the day's legs allow it at all.
 */
export function scoredTickets(selections: Selection[]): TierTicket[] {
  const atLeast = (min: number) => selections.filter((s) => (s.confidence ?? 0) >= min);
  const tickets = generateDay(atLeast(MIN_CONFIDENCE)).filter((t) => t.tier <= STRICT_MAX_TIER);
  const missing = new Set(TIERS.filter((t) => t > STRICT_MAX_TIER));
  for (const min of BIG_TIER_STEPS) {
    if (!missing.size) break;
    for (const t of generateDay(atLeast(min))) {
      if (!missing.delete(t.tier)) continue;
      tickets.push({ ...t, featured: false }); // featuring is for the small tiers only
    }
  }
  return tickets.sort((a, b) => a.tier - b.tier);
}

/** One call per enabled league. A failing league is reported, not fatal: the market alone still prices it. */
async function loadSeasons(db: Db, fetchSeason: FetchFdSeason) {
  const codes = (
    await db.query<{ code: string }>("select football_data_code as code from public.competitions where is_enabled and football_data_code is not null order by id")
  ).rows.map((r) => r.code);
  const seasons = new Map<string, Result[]>();
  const statsErrors: string[] = [];
  for (const code of codes) {
    try {
      seasons.set(code, toResults(await fetchSeason(code)));
    } catch (e) {
      statsErrors.push(`${code} : ${(e as Error).message}`);
    }
  }
  return { seasons, statsErrors };
}

/**
 * The whole day in one statement, so it is stored completely or not at all. A concurrent run that
 * lost the race inserts nothing (on conflict) and reports "already-generated".
 */
async function insertDay(db: Db, tickets: TierTicket[], day: string, now: Date): Promise<number> {
  const payload = tickets.map((t) => ({
    title: `Combiné ~${t.tier}`, category: String(t.tier), total_odds: t.totalOdds, probability: t.probability, featured: t.featured,
    legs: t.legs.map((l, i) => ({
      position: i + 1, match_id: l.matchId, market: l.market, pick: l.pick, odds: l.odds, observed_at: l.observedAt,
      rationale: `Cote ${l.odds.toFixed(2)}, ${rationaleProbability(l)}${l.dropped ? ", cote en baisse" : ""}${rationaleConfidence(l)}`,
    })),
  }));
  // `$1::text::jsonb`, not `$1::jsonb`: the postgres driver JSON-encodes jsonb params a second time.
  const { rows } = await db.query(
    `with t as (
       insert into public.tickets (title, category, total_odds, estimated_probability, featured, match_day, generated_at, expires_at, methodology_version)
       select x.title, x.category, x.total_odds, x.probability, x.featured, $2::date, $3, null, $4
       from jsonb_to_recordset($1::text::jsonb) as x(title text, category text, total_odds numeric, probability numeric, featured boolean)
       on conflict (match_day, category) where match_day is not null do nothing
       returning id, category
     ), s as (
       insert into public.ticket_selections (ticket_id, match_id, market_key, selection_key, odds_at_generation, observed_at, rationale, position)
       select t.id, l.match_id, l.market, l.pick, l.odds, l.observed_at, l.rationale, l.position
       from t
       join jsonb_to_recordset($1::text::jsonb) as x(category text, legs jsonb) on x.category = t.category
       cross join lateral jsonb_to_recordset(x.legs) as l(position int, match_id bigint, market text, pick text, odds numeric, observed_at timestamptz, rationale text)
     )
     select count(*)::int as n from t`,
    [JSON.stringify(payload), day, now.toISOString(), METHODOLOGY_VERSION],
  );
  return (rows[0] as { n: number }).n;
}

function rationaleConfidence(l: TierTicket["legs"][number]): string {
  if (l.confidence === undefined) return "";
  return `. Confiance ${l.confidence}/100${l.confidenceReasons?.length ? ` (${l.confidenceReasons.join(", ")})` : ""}`;
}

const pct = (p: number) => `${(p * 100).toFixed(1)} %`;

function rationaleProbability(l: TierTicket["legs"][number]): string {
  if (l.modelProbability === undefined) return `probabilité selon le marché ${pct(l.probability)}`;
  return `probabilité estimée ${pct(l.probability)} (marché ${pct(l.marketProbability!)}, statistiques de la saison ${pct(l.modelProbability)})`;
}
