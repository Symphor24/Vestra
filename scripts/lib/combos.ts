import { generateDay, isPoker, type Selection, type TierTicket } from "../../src/lib/combos/tiers.ts";
import { METHODOLOGY_VERSION, RULES } from "../../src/lib/combos/generate.ts";
import { MIN_CONFIDENCE } from "../../src/lib/combos/confidence.ts";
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

export const GENERATION_HOUR_UTC = 13;

/**
 * Tomorrow's tickets, built once from the day's markets (and season stats if given) and never touched again.
 * With `af`, every leg is scored first and only legs at MIN_CONFIDENCE or above are used.
 * `forDay` is a manual catch-up: the 13:00 rule only paces the automatic run for tomorrow, and the tiers
 * still missing that day are added next to the existing tickets.
 */
export async function generateCombos(
  db: Db, now: Date, fetchSeason?: FetchFdSeason, af?: ApiFootball, forDay?: string,
  /** Receives the day's scored selections (for the poker tickets). */
  scored: Selection[] = [],
): Promise<CombosResult> {
  let day = forDay ?? new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10);
  if (!forDay && now.getUTCHours() < GENERATION_HOUR_UTC) {
    // GitHub starts the afternoon crons hours late or drops them: a day they left without tickets is caught up that morning.
    const today = now.toISOString().slice(0, 10);
    const done = await db.query("select 1 from public.tickets where match_day = $1::date and kind = 'day' limit 1", [today]);
    if (done.rows.length) return { day, created: 0, skipped: "before-13h" };
    day = today;
  }
  // A manual run for an explicit day adds the tiers still missing; existing tickets are never touched (on conflict).
  const existing = await db.query("select 1 from public.tickets where match_day = $1::date and kind = 'day' limit 1", [day]);
  if (existing.rows.length && !forDay) return { day, created: 0, skipped: "already-generated" };

  const { seasons, statsErrors } = fetchSeason ? await loadSeasons(db, fetchSeason) : { seasons: undefined, statsErrors: undefined };
  // Matches about to start (or started: the day can be today) cannot be checked before placing.
  const selections = await loadSelections(db, day, seasons, new Date(now.getTime() + RULES.minMinutesBeforeKickoff * 60_000));
  let enrich: Pick<CombosResult, "requests" | "shortlisted" | "enrichErrors"> = {};
  let tickets: TierTicket[];
  if (af) {
    const r = await enrichSelections(db, af, selections, now, await afRequestsLeft(db, now));
    enrich = { requests: r.requests, shortlisted: r.shortlisted, enrichErrors: r.errors };
    scored.push(...r.selections);
    tickets = scoredTickets(r.selections);
  } else tickets = generateDay(selections);
  if (!tickets.length) return { day, created: 0, skipped: null, statsErrors, ...enrich };
  const created = await insertDay(db, tickets, day, now);
  return { day, created, skipped: created ? null : "already-generated", statsErrors, ...enrich };
}

/** Only legs at MIN_CONFIDENCE or above; a tier they cannot reach that day is simply not offered. */
export function scoredTickets(selections: Selection[]): TierTicket[] {
  return generateDay(selections.filter((s) => (s.confidence ?? 0) >= MIN_CONFIDENCE));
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
export async function insertDay<S extends Selection<string>>(
  db: Db, tickets: TierTicket<S>[], day: string, now: Date, specialId: (leg: S) => number | null = () => null, kind: "day" | "week" | "special" = "day",
): Promise<number> {
  const name = kind === "week" ? "Combiné de la semaine" : kind === "special" ? "Combiné spécial" : null;
  const payload = tickets.map((t) => ({
    title: `${name ?? (isPoker(t.tier) ? "Coup de poker" : "Combiné")} ~${t.tier}`, category: String(t.tier), total_odds: t.totalOdds, probability: t.probability, featured: t.featured,
    legs: t.legs.map((l, i) => ({
      position: i + 1, match_id: l.matchId, market: l.market, pick: l.pick, odds: l.odds, observed_at: l.observedAt, special_selection_id: specialId(l),
      rationale: `Cote ${l.odds.toFixed(2)}, ${rationaleProbability(l)}${l.dropped ? ", cote en baisse" : ""}${rationaleConfidence(l)}`,
    })),
  }));
  // `$1::text::jsonb`, not `$1::jsonb`: the postgres driver JSON-encodes jsonb params a second time.
  const { rows } = await db.query(
    `with t as (
       insert into public.tickets (title, category, total_odds, estimated_probability, featured, match_day, generated_at, expires_at, methodology_version, kind)
       select x.title, x.category, x.total_odds, x.probability, x.featured, $2::date, $3, null, $4, $5
       from jsonb_to_recordset($1::text::jsonb) as x(title text, category text, total_odds numeric, probability numeric, featured boolean)
       on conflict (match_day, category, kind) where match_day is not null do nothing
       returning id, category
     ), s as (
       insert into public.ticket_selections (ticket_id, match_id, market_key, selection_key, odds_at_generation, observed_at, rationale, position, special_selection_id)
       select t.id, l.match_id, l.market, l.pick, l.odds, l.observed_at, l.rationale, l.position, l.special_selection_id
       from t
       join jsonb_to_recordset($1::text::jsonb) as x(category text, legs jsonb) on x.category = t.category
       cross join lateral jsonb_to_recordset(x.legs) as l(position int, match_id bigint, market text, pick text, odds numeric, observed_at timestamptz, rationale text, special_selection_id bigint)
     )
     select count(*)::int as n from t`,
    [JSON.stringify(payload), day, now.toISOString(), METHODOLOGY_VERSION, kind],
  );
  return (rows[0] as { n: number }).n;
}

function rationaleConfidence(l: Selection<string>): string {
  if (l.confidence === undefined) return "";
  return `. Confiance ${l.confidence}/100${l.confidenceReasons?.length ? ` (${l.confidenceReasons.join(", ")})` : ""}`;
}

const pct = (p: number) => `${(p * 100).toFixed(1)} %`;

function rationaleProbability(l: Selection<string>): string {
  if (l.modelProbability === undefined) return `probabilité selon le marché ${pct(l.probability)}`;
  return `probabilité estimée ${pct(l.probability)} (marché ${pct(l.marketProbability!)}, statistiques de la saison ${pct(l.modelProbability)})`;
}
