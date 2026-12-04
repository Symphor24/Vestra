import { BIG_TIER_STEPS, confidence, type MatchContext, type TeamContext } from "../../src/lib/combos/confidence.ts";
import type { Selection } from "../../src/lib/combos/tiers.ts";
import { AfApiError, UEFA_LEAGUES, type AfFixture, type AfStanding, type ApiFootball } from "./api-football.ts";
import { cachedForDay } from "./af-cache.ts";
import type { Db } from "./db.ts";
import type { HttpError } from "./http.ts";
import { sameTeam } from "./results.ts";

/** Step 3 of the funnel only looks closer at this many matches. */
export const SHORTLIST = 60;
// Head-to-head can still add 10 points: a match below this before step 3 can never reach the lowest step.
const PREFILTER = BIG_TIER_STEPS.at(-1)! - 10;
const H2H_GAMES = 5;
const FINISHED = new Set(["FT", "AET", "PEN"]);
const DAY_MS = 86_400_000;

/** Rivalries the API does not flag. Names are matched like provider names (sameTeam), in either order. */
export const DERBIES: [string, string][] = [
  ["Arsenal", "Tottenham"], ["Liverpool", "Everton"], ["Manchester United", "Manchester City"], ["Chelsea", "Tottenham"],
  ["Real Madrid", "Atletico Madrid"], ["Barcelona", "Espanyol"], ["Sevilla", "Real Betis"], ["Real Madrid", "Barcelona"],
  ["Inter", "AC Milan"], ["Roma", "Lazio"], ["Juventus", "Torino"], ["Genoa", "Sampdoria"], ["Juventus", "Inter"],
  ["Borussia Dortmund", "Schalke 04"], ["Bayern Munich", "Borussia Dortmund"], ["Hamburger SV", "St. Pauli"],
  ["Paris Saint Germain", "Marseille"], ["Lyon", "Saint Etienne"], ["Nice", "Monaco"], ["Lens", "Lille"],
  ["Ajax", "Feyenoord"], ["Ajax", "PSV Eindhoven"], ["Feyenoord", "PSV Eindhoven"],
  ["Benfica", "Sporting CP"], ["Benfica", "FC Porto"], ["FC Porto", "Sporting CP"],
  ["Club Brugge", "Anderlecht"], ["Club Brugge", "Cercle Brugge"], ["Antwerp", "Beerschot"], ["Standard Liege", "Anderlecht"],
  ["Celtic", "Rangers"], ["Hearts", "Hibernian"], ["Dundee", "Dundee Utd"], ["Aberdeen", "Rangers"],
  ["FC Basel", "FC Zurich"], ["FC Zurich", "Grasshoppers"], ["BSC Young Boys", "FC Basel"],
  ["Rapid Vienna", "Austria Vienna"], ["Red Bull Salzburg", "Rapid Vienna"],
  ["FC Copenhagen", "Brondby"], ["Rosenborg", "Molde"], ["Valerenga", "Lillestrom"],
];

export function isDerby(home: string, away: string): boolean {
  return DERBIES.some(([a, b]) => (sameTeam(home, a) && sameTeam(away, b)) || (sameTeam(home, b) && sameTeam(away, a)));
}

export interface EnrichResult {
  selections: Selection[];
  requests: number;
  shortlisted: number;
  errors: string[];
}

interface MatchInfo { id: string; fixtureId: number; league: number; season: number; homeAf: number; awayAf: number; home: string; away: string; kickoff: string }

class BudgetSpent extends Error {}

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * Scores every selection 0–100 (steps 2 and 3 of the funnel). Step 2 ranks matches on cached standings;
 * step 3 spends injuries + head-to-head calls on the SHORTLIST best ones only. Matches that could not
 * be looked at closely (out of the shortlist, missing data, call failed, budget spent) score 0 and so
 * never enter a ticket: a gap in the data is never filled with a guess.
 */
export async function enrichSelections(db: Db, af: ApiFootball, selections: Selection[], now: Date, budget: number): Promise<EnrichResult> {
  const out: EnrichResult = { selections: selections.map((s) => ({ ...s, confidence: 0, confidenceReasons: [] })), requests: 0, shortlisted: 0, errors: [] };
  const spend = <T>(fn: () => Promise<T>): Promise<T> => {
    if (out.requests >= budget) throw new BudgetSpent("Budget de requêtes API-Football atteint");
    out.requests++;
    return fn();
  };
  const cached = <T>(key: string, fetch: () => Promise<T>) => cachedForDay(db, key, now, () => spend(fetch));
  const fail = (what: string, e: unknown) => {
    out.errors.push(`${what} : ${(e as Error).message}`);
    // Quota, plan or budget problem: the next calls would fail too.
    return e instanceof AfApiError || e instanceof BudgetSpent || (e as HttpError).status === 429;
  };

  const ids = [...new Set(selections.map((s) => s.matchId))];
  if (!ids.length) return out;
  const matches = (
    await db.query<{ id: string; fixture: string; league: number; season: number; home_af: string; away_af: string; home: string; away: string; kickoff: string }>(
      `select m.id::text as id, m.api_football_id::text as fixture, c.af_league_id as league, m.af_season as season,
         h.af_id::text as home_af, a.af_id::text as away_af, h.name as home, a.name as away, m.kickoff_at as kickoff
       from public.matches m join public.competitions c on c.id = m.competition_id
       join public.teams h on h.id = m.home_team_id join public.teams a on a.id = m.away_team_id
       where m.id = any($1::bigint[]) and m.api_football_id is not null and m.af_season is not null
         and c.af_league_id is not null and h.af_id is not null and a.af_id is not null`,
      [ids],
    )
  ).rows.map((m): MatchInfo => ({
    id: m.id, fixtureId: Number(m.fixture), league: m.league, season: m.season, homeAf: Number(m.home_af), awayAf: Number(m.away_af),
    home: m.home, away: m.away, kickoff: new Date(m.kickoff).toISOString(),
  }));

  // Step 2: standings (one call per league, cached for the day) and a first score without step-3 data.
  const tables = new Map<string, AfStanding[]>();
  for (const key of new Set(matches.map((m) => `${m.league}:${m.season}`))) {
    const [league, season] = key.split(":").map(Number);
    try {
      tables.set(key, await cached(`standings:${key}`, () => af.standings(league, season)));
    } catch (e) {
      if (fail(`Classement ${key}`, e)) return out;
    }
  }
  const team = (m: MatchInfo, afId: number): TeamContext | null => {
    const s = tables.get(`${m.league}:${m.season}`)?.find((x) => x.teamId === afId);
    return s ? { rank: s.rank, points: s.points, tableSize: s.tableSize, form: s.form, all: s.all, home: s.home, away: s.away, missing: 0, europeNearby: false } : null;
  };
  const contexts = new Map<string, MatchContext>();
  for (const m of matches) {
    const home = team(m, m.homeAf), away = team(m, m.awayAf);
    if (home && away) contexts.set(m.id, { home, away, derby: isDerby(m.home, m.away), h2h: [] });
  }
  const bestScore = (id: string) =>
    Math.max(0, ...out.selections.filter((s) => s.matchId === id).map((s) => confidence(s.market, s.pick, s.probability, contexts.get(id)!).score));
  const shortlist = matches
    .filter((m) => contexts.has(m.id))
    .map((m) => ({ m, best: bestScore(m.id) }))
    .filter((x) => x.best >= PREFILTER)
    .sort((a, b) => b.best - a.best || a.m.id.localeCompare(b.m.id))
    .slice(0, SHORTLIST)
    .map((x) => x.m);
  out.shortlisted = shortlist.length;
  if (!shortlist.length) return out;

  // Step 3a: European calendar around the day (one cached call per UEFA competition).
  const europe = new Map<number, number[]>(); // team → kickoff times
  const day = Date.parse(shortlist[0].kickoff.slice(0, 10));
  const [from, to] = [iso(day - 4 * DAY_MS), iso(day + 4 * DAY_MS)];
  const uefaSeason = matches.find((m) => UEFA_LEAGUES.includes(m.league))?.season ?? (new Date(day).getUTCMonth() >= 6 ? new Date(day).getUTCFullYear() : new Date(day).getUTCFullYear() - 1);
  for (const league of UEFA_LEAGUES) {
    try {
      const list = await cached<AfFixture[]>(`uefa:${league}:${uefaSeason}:${from}:${to}`, () => af.fixturesRange(league, uefaSeason, from, to));
      for (const f of list) for (const t of [f.homeId, f.awayId]) europe.set(t, [...(europe.get(t) ?? []), Date.parse(f.date)]);
    } catch (e) {
      if (fail(`Calendrier européen ${league}`, e)) return out;
    }
  }

  // Step 3b: injuries and head-to-head for the shortlist only.
  const scored = new Set<string>();
  for (const m of shortlist) {
    const c = contexts.get(m.id)!;
    try {
      // Cached: the special markets read the same injuries.
      const injuries = await cached(`injuries:${m.fixtureId}`, () => af.injuries(m.fixtureId));
      const h2h = await cached(`h2h:${m.homeAf}-${m.awayAf}`, () => af.headToHead(m.homeAf, m.awayAf, H2H_GAMES));
      const missing = (afId: number) => injuries.filter((i) => i.teamId === afId && i.type === "Missing Fixture").length;
      const kickoff = Date.parse(m.kickoff);
      const near = (afId: number) => (europe.get(afId) ?? []).some((t) => t !== kickoff && Math.abs(t - kickoff) < 4 * DAY_MS);
      Object.assign(c.home, { missing: missing(m.homeAf), europeNearby: near(m.homeAf) });
      Object.assign(c.away, { missing: missing(m.awayAf), europeNearby: near(m.awayAf) });
      c.h2h = h2h
        .filter((f) => FINISHED.has(f.status) && f.fullTime.home !== null && f.fullTime.away !== null)
        .map((f) => (f.homeId === m.homeAf ? { for: f.fullTime.home!, against: f.fullTime.away! } : { for: f.fullTime.away!, against: f.fullTime.home! }));
      scored.add(m.id);
    } catch (e) {
      if (fail(`${m.home} – ${m.away}`, e)) break;
    }
  }

  for (const s of out.selections) {
    if (!scored.has(s.matchId)) continue;
    const r = confidence(s.market, s.pick, s.probability, contexts.get(s.matchId)!);
    s.confidence = r.score;
    s.confidenceReasons = r.reasons;
  }
  return out;
}
