import { normalizedProbabilities } from "../../src/lib/odds/calc.ts";
import { HISTORY, lineConfidence, scorerConfidence, SPECIAL_MIN_CONFIDENCE, type Confidence, type PlayerGame, type StatLine } from "../../src/lib/specials/confidence.ts";
import { specialLabel, type SpecialMarket, type SpecialPick } from "../../src/lib/specials/markets.ts";
import { RULES } from "../../src/lib/combos/generate.ts";
import { generateSpecialTickets, type PokerSelection } from "../../src/lib/combos/tiers.ts";
import { settleSpecial, type SpecialTotals } from "../../src/lib/specials/settle.ts";
import { cachedForDay } from "./af-cache.ts";
import { AfApiError, type AfInjury, type AfOdds, type ApiFootball } from "./api-football.ts";
import { insertDay } from "./combos.ts";
import type { Db } from "./db.ts";
import type { HttpError } from "./http.ts";
import { teamTokens } from "./results.ts";

type LineMarket = Exclude<SpecialMarket, "scorer">;
/** API-Football bet ids, verified on the Pro plan (2026-12-04). */
const LINE_BETS: Record<LineMarket, number> = { corners: 45, cards: 80, offsides: 164, shots_on_target: 87 };
const SCORER_BET = 92;
const COLUMN: Record<LineMarket, string> = { corners: "corners", cards: "yellow + red", offsides: "offsides", shots_on_target: "shots_on_goal" };
const GENERATION_HOUR_UTC = 13;

interface Candidate {
  matchId: string;
  market: SpecialMarket;
  line: number | null;
  pick: SpecialPick;
  player: { id: number; name: string; teamId: number } | null;
  odds: number;
  bookmaker: string;
  confidence: Confidence;
}

interface Match {
  id: string; fixture: string; league: number; season: number; home: string; away: string;
  home_id: string; away_id: string; home_name: string; away_name: string; kickoff_at: string | Date;
}

/**
 * Poker rule: the statistics confirm a pick when the two teams' recent matches (or the player's) saw it
 * happen more often than the bookmaker's price says. A score of 0 means too little history, an expected
 * total on the wrong side of the line or an uncertain starter: never confirmed.
 */
export const confirms = (c: Confidence, marketProbability: number) => c.score > 0 && c.rate !== undefined && c.rate >= marketProbability;

/**
 * Share of a scorer price that is not margin. The anytime-scorer market cannot be devigged (several players
 * score), and its margin runs at 20–30 %: taken at 1 / price, scorers would look free and fill every poker ticket.
 */
export const SCORER_FAIR_SHARE = 0.8;

function pokerLeg(c: Candidate, marketProbability: number, m: Match, now: Date, probability = marketProbability): PokerSelection | null {
  return confirms(c.confidence, marketProbability) ? specialLeg(c, marketProbability, m, now, probability) : null;
}

/** A special selection as a ticket leg (poker or special tickets). */
function specialLeg(c: Candidate, marketProbability: number, m: Match, now: Date, probability = marketProbability): PokerSelection {
  return {
    matchId: m.id, teamIds: [m.home_id, m.away_id], kickoffAt: new Date(m.kickoff_at).toISOString(),
    market: c.market, pick: c.pick, odds: c.odds, probability, marketProbability,
    confidence: c.confidence.score, confidenceReasons: c.confidence.reasons, observedAt: now.toISOString(), dropped: false,
    label: specialLabel(c.market, c.pick, c.line, c.player?.name ?? null), matchLabel: `${m.home_name} – ${m.away_name}`,
    special: { market: c.market, line: c.line, pick: c.pick, player: c.player, bookmaker: c.bookmaker, confidence: c.confidence.score, reasons: c.confidence.reasons },
  };
}

/** bet365 when it prices the bet, else the first book that does (alphabetical): one source per bet. */
function pickBet(o: AfOdds, betId: number) {
  const books = o.bookmakers
    .map((b) => ({ name: b.name, bet: b.bets.find((x) => x.id === betId) }))
    .filter((b) => b.bet)
    .sort((a, b) => Number(b.name === "Bet365") - Number(a.name === "Bet365") || a.name.localeCompare(b.name));
  return books[0] ? { bookmaker: `af:${books[0].name.toLowerCase()}`, values: books[0].bet!.values } : null;
}

/** "Over 9.5"/"Under 9.5" pairs at half lines (whole lines can push): line → prices. */
export function overUnderLines(values: { value: string; odd: string }[]): Map<number, { over: number; under: number }> {
  const lines = new Map<number, { over?: number; under?: number }>();
  for (const { value, odd } of values) {
    const m = /^(Over|Under) (\d+\.5)$/.exec(value.trim());
    const price = Number(odd);
    if (!m || !(price > 1)) continue;
    const line = Number(m[2]);
    lines.set(line, { ...lines.get(line), [m[1].toLowerCase()]: price });
  }
  return new Map([...lines].filter(([, p]) => p.over && p.under) as [number, { over: number; under: number }][]);
}

/** Bookmaker and stats names differ ("Bruno Fernandes" / "B. Fernandes"): same last word and same first initial. */
export function samePlayer(a: string, b: string): boolean {
  const [x, y] = [teamTokens(a), teamTokens(b)];
  if (!x.length || !y.length || x.at(-1) !== y.at(-1)) return false;
  return x.length === 1 || y.length === 1 || x[0][0] === y[0][0];
}

export interface SpecialsResult {
  day: string;
  created: number;
  skipped: "before-13h" | "already-generated" | null;
  requests: number;
  errors: string[];
  /** Special tickets built from the published selections (see generateSpecialTickets). */
  tickets?: number;
}

/**
 * Tomorrow's special selections, once a day from 13:00 UTC: every over/under line and scorer the
 * bookmaker prices is scored from our statistics history; only the best line per match and market,
 * and scorers, at SPECIAL_MIN_CONFIDENCE or above are kept. A market without odds or history is skipped.
 * `poker` collects every line and scorer the statistics confirm (see pokerLeg), whatever its score.
 * `forDay` is a manual catch-up of that day, whatever the hour (once: a day with selections is left alone).
 */
export async function generateSpecials(db: Db, af: ApiFootball, now: Date, budget: number, poker: PokerSelection[] = [], forDay?: string): Promise<SpecialsResult> {
  const generated = async (d: string) => (await db.query("select 1 from public.special_selections where match_day = $1::date limit 1", [d])).rows.length > 0;
  let day = forDay ?? new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10);
  if (!forDay && now.getUTCHours() < GENERATION_HOUR_UTC) {
    // Like the combos: a day the afternoon crons left without selections is caught up that morning.
    const today = now.toISOString().slice(0, 10);
    if (await generated(today)) return { day, created: 0, skipped: "before-13h", requests: 0, errors: [] };
    day = today;
  }
  const out: SpecialsResult = { day, created: 0, skipped: null, requests: 0, errors: [] };
  if (await generated(day)) return { ...out, skipped: "already-generated" };

  const matches = (
    await db.query<Match>(
      `select m.id::text as id, m.api_football_id::text as fixture, c.af_league_id as league, m.af_season as season,
         h.af_id::text as home, a.af_id::text as away, h.id::text as home_id, a.id::text as away_id,
         h.name as home_name, a.name as away_name, m.kickoff_at
       from public.matches m join public.competitions c on c.id = m.competition_id
       join public.teams h on h.id = m.home_team_id join public.teams a on a.id = m.away_team_id
       where m.status = 'scheduled' and (m.kickoff_at at time zone 'UTC')::date = $1::date and m.kickoff_at > $2
         and m.api_football_id is not null and m.af_season is not null and h.af_id is not null and a.af_id is not null`,
      // Matches about to start (the day can be today) cannot be checked before placing, as for the combos.
      [day, new Date(now.getTime() + RULES.minMinutesBeforeKickoff * 60_000).toISOString()],
    )
  ).rows;
  if (!matches.length) return out;
  const stop = (e: unknown) => e instanceof AfApiError || (e as HttpError).status === 429;
  const call = async <T>(fn: () => Promise<T>) => {
    if (out.requests >= budget) throw new AfApiError(429, "Budget de requêtes API-Football atteint");
    out.requests++;
    return fn();
  };

  // Today's odds of the day's leagues (special bets come with the classic ones).
  const odds = new Map<number, AfOdds>();
  leagues: for (const key of new Set(matches.map((m) => `${m.league}:${m.season}`))) {
    const [league, season] = key.split(":").map(Number);
    for (let page = 1, total = 1; page <= total; page++) {
      try {
        const r = await call(() => af.leagueOdds(league, season, day, page));
        total = r.totalPages;
        for (const o of r.items) odds.set(o.fixtureId, o);
      } catch (e) {
        out.errors.push(`Cotes ligue ${league} : ${(e as Error).message}`);
        if (stop(e)) break leagues;
        continue leagues;
      }
    }
  }

  const teams = [...new Set(matches.flatMap((m) => [m.home, m.away]))];
  const history = (
    await db.query<{ team: string; fixture: string; is_home: boolean; goals_against: number | null; fouls: number | null } & Record<string, number | null>>(
      `select * from (
         select s.team_af_id::text as team, s.fixture_id::text as fixture, s.is_home, s.goals_against, s.fouls,
           s.corners as corners_for, o.corners as corners_against,
           s.yellow + s.red as cards_for, o.yellow + o.red as cards_against,
           s.offsides as offsides_for, o.offsides as offsides_against,
           s.shots_on_goal as shots_on_target_for, o.shots_on_goal as shots_on_target_against,
           row_number() over (partition by s.team_af_id order by s.kickoff_at desc) as n
         from public.fixture_team_stats s
         join public.fixture_team_stats o on o.fixture_id = s.fixture_id and o.team_af_id = s.opponent_af_id
         where s.team_af_id = any($1::bigint[]) and s.kickoff_at < $2::date
       ) x where n <= $3 order by team, n`,
      [teams, day, HISTORY],
    )
  ).rows;
  const of = (team: string) => history.filter((h) => h.team === team);
  const lines = (team: string, market: LineMarket): StatLine[] =>
    of(team).flatMap((h) => (h[`${market}_for`] === null || h[`${market}_against`] === null ? [] : [{ for: h[`${market}_for`]!, against: h[`${market}_against`]!, home: h.is_home }]));
  const avgOf = (xs: (number | null)[]) => {
    const v = xs.filter((x): x is number => x !== null);
    return v.length >= 5 ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };

  const keep: Candidate[] = [];
  const legs: PokerSelection[] = []; // the kept ones, for the special tickets
  for (const m of matches) {
    const o = odds.get(Number(m.fixture));
    if (!o) continue;
    for (const market of Object.keys(LINE_BETS) as LineMarket[]) {
      const bet = pickBet(o, LINE_BETS[market]);
      if (!bet) continue;
      const fouls = market === "cards" ? avgOf(of(m.home).map((h) => h.fouls)) : null;
      const foulsAway = market === "cards" ? avgOf(of(m.away).map((h) => h.fouls)) : null;
      let best: { c: Candidate; p: number } | null = null;
      for (const [line, price] of overUnderLines(bet.values)) {
        const [pOver, pUnder] = normalizedProbabilities([price.over, price.under]) ?? [];
        if (pOver === undefined) continue;
        for (const [pick, p, odd] of [["over", pOver, price.over], ["under", pUnder, price.under]] as const) {
          const c = lineConfidence(market, pick, line, p, lines(m.home, market), lines(m.away, market), fouls !== null && foulsAway !== null ? fouls + foulsAway : undefined);
          const candidate: Candidate = { matchId: m.id, market, line, pick, player: null, odds: odd, bookmaker: bet.bookmaker, confidence: c };
          if (c.score >= SPECIAL_MIN_CONFIDENCE && (!best || c.score > best.c.confidence.score)) best = { c: candidate, p };
          const leg = pokerLeg(candidate, p, m, now);
          if (leg) poker.push(leg);
        }
      }
      if (best) {
        keep.push(best.c);
        legs.push(specialLeg(best.c, best.p, m, now));
      }
    }
    try {
      const found = await scorers(db, m, o, of, avgOf, (fixture) => cachedForDay(db, `injuries:${fixture}`, now, () => call(() => af.injuries(fixture))));
      for (const c of found.filter((x) => x.confidence.score >= SPECIAL_MIN_CONFIDENCE)) {
        keep.push(c);
        legs.push(specialLeg(c, 1 / c.odds, m, now, SCORER_FAIR_SHARE / c.odds));
      }
      for (const c of found) {
        const leg = pokerLeg(c, 1 / c.odds, m, now, SCORER_FAIR_SHARE / c.odds);
        if (leg) poker.push(leg);
      }
    } catch (e) {
      out.errors.push(`Buteurs ${m.fixture} : ${(e as Error).message}`);
      if (stop(e)) break;
    }
  }
  out.created = await insert(db, keep, day, now);
  out.tickets = await insertSpecialTickets(db, legs, day, now);
  return out;
}

const specialKey = (matchId: string, market: string, line: number | null, pick: string, player: string | number | null) =>
  `${matchId}|${market}|${line ?? ""}|${pick}|${player ?? ""}`;

/** Each leg points at its special_selections row, so the statistics settle it. */
async function insertSpecialTickets(db: Db, legs: PokerSelection[], day: string, now: Date): Promise<number> {
  const tickets = generateSpecialTickets(legs);
  if (!tickets.length) return 0;
  const ids = new Map(
    (await db.query<{ id: string; match_id: string; market: string; line: number | null; pick: string; player: string | null }>(
      "select id::text as id, match_id::text, market, line::float8 as line, pick, player_af_id::text as player from public.special_selections where match_day = $1::date",
      [day],
    )).rows.map((r) => [specialKey(r.match_id, r.market, r.line, r.pick, r.player), Number(r.id)]),
  );
  const idOf = (l: PokerSelection) => ids.get(specialKey(l.matchId, l.special!.market, l.special!.line, l.special!.pick, l.special!.player?.id ?? null)) ?? null;
  return insertDay(db, tickets, day, now, idOf, "special");
}

type HistoryRow = { team: string; fixture: string; goals_against: number | null };

async function scorers(
  db: Db, m: { id: string; fixture: string; home: string; away: string }, o: AfOdds,
  of: (team: string) => HistoryRow[], avgOf: (xs: (number | null)[]) => number | null,
  injuriesOf: (fixture: number) => Promise<AfInjury[]>,
): Promise<Candidate[]> {
  const bet = pickBet(o, SCORER_BET);
  if (!bet) return [];
  const fixtures = [...of(m.home), ...of(m.away)].map((h) => h.fixture);
  const lines = (
    await db.query<{ fixture: string; player: string; team: string; name: string; minutes: number | null; substitute: boolean; shots_on: number | null; goals: number | null }>(
      `select fixture_id::text as fixture, player_af_id::text as player, team_af_id::text as team, name, minutes, substitute, shots_on, goals
       from public.fixture_player_stats where fixture_id = any($1::bigint[]) and team_af_id = any($2::bigint[])`,
      [fixtures, [m.home, m.away]],
    )
  ).rows;
  const roster = [...new Map(lines.map((l) => [l.player, l])).values()];
  const found: Candidate[] = [];
  for (const { value, odd } of bet.values) {
    const price = Number(odd);
    const matches = roster.filter((r) => samePlayer(value, r.name));
    if (matches.length !== 1 || !(price > 1)) continue; // unknown or ambiguous name: never guessed
    const p = matches[0];
    const teamGames = of(p.team).map((h) => h.fixture); // most recent first
    const games: PlayerGame[] = teamGames.map((f) => {
      const l = lines.find((x) => x.fixture === f && x.player === p.player);
      return l ? { minutes: l.minutes, substitute: l.substitute, goals: l.goals, shotsOn: l.shots_on } : { minutes: null, substitute: false, goals: null, shotsOn: null };
    });
    const opponent = p.team === m.home ? m.away : m.home;
    const conceded = avgOf(of(opponent).map((h) => h.goals_against));
    // Implied probability with the margin left in: across ~50 players it cannot be removed reliably.
    const pre = scorerConfidence(1 / price, games, conceded, false);
    if (pre.score < SPECIAL_MIN_CONFIDENCE && !confirms(pre, 1 / price)) continue; // neither published nor poker
    found.push({ matchId: m.id, market: "scorer", line: null, pick: "yes", player: { id: Number(p.player), name: value, teamId: Number(p.team) }, odds: price, bookmaker: bet.bookmaker, confidence: pre });
  }
  if (!found.length) return [];
  // Availability is only checked for the players who would make it: one call per such match.
  const out = new Set((await injuriesOf(Number(m.fixture))).map((i) => i.playerId));
  return found.filter((c) => !out.has(c.player!.id));
}

async function insert(db: Db, list: Candidate[], day: string, now: Date): Promise<number> {
  if (!list.length) return 0;
  const { rows } = await db.query(
    `insert into public.special_selections (match_id, match_day, market, line, pick, player_af_id, player_name, team_af_id, odds, bookmaker, confidence, rationale, generated_at)
     select x.match_id, $2::date, x.market, x.line, x.pick, x.player_id, x.player_name, x.team_id, x.odds, x.bookmaker, x.confidence, x.rationale, $3
     from jsonb_to_recordset($1::text::jsonb) as x(match_id bigint, market text, line numeric, pick text, player_id bigint, player_name text, team_id bigint,
       odds numeric, bookmaker text, confidence int, rationale text)
     on conflict do nothing
     returning 1`,
    [JSON.stringify(list.map((c) => ({
      match_id: c.matchId, market: c.market, line: c.line, pick: c.pick, player_id: c.player?.id ?? null, player_name: c.player?.name ?? null,
      team_id: c.player?.teamId ?? null, odds: c.odds, bookmaker: c.bookmaker, confidence: c.confidence.score,
      // The score and the odds have their own columns: the rationale only says why.
      rationale: `${c.confidence.reasons.join(", ")}.`,
    }))), day, now.toISOString()],
  );
  return rows.length;
}

/** Settles special selections whose match is over and whose statistics are stored. */
export async function settleSpecials(db: Db, now: Date): Promise<number> {
  const rows = (
    await db.query<{ id: string; market: SpecialMarket; pick: SpecialPick; line: number | null; status: string; fixture: string | null; player: string | null }>(
      `select s.id::text as id, s.market, s.pick, s.line::float8 as line, m.status, m.api_football_id::text as fixture, s.player_af_id::text as player
       from public.special_selections s join public.matches m on m.id = s.match_id
       where s.result is null and m.status in ('finished', 'postponed', 'cancelled')`,
    )
  ).rows;
  let settled = 0;
  for (const r of rows) {
    let totals: SpecialTotals | null = null;
    let player: { minutes: number | null; goals: number | null } | null | undefined;
    if (r.fixture && r.status === "finished") {
      const sides = (await db.query<{ corners: number | null; cards: number | null; offsides: number | null; shots: number | null }>(
        `select corners, ${COLUMN.cards} as cards, offsides, shots_on_goal as shots from public.fixture_team_stats where fixture_id = $1`, [r.fixture],
      )).rows;
      // A total exists only when both sides have the figure.
      const sum = (k: keyof (typeof sides)[number]) => (sides.length === 2 && sides.every((s) => s[k] !== null) ? sides[0][k]! + sides[1][k]! : null);
      if (sides.length === 2) totals = { corners: sum("corners"), cards: sum("cards"), offsides: sum("offsides"), shots_on_target: sum("shots") };
      if (r.market === "scorer") {
        const known = (await db.query("select 1 from public.fixture_player_stats where fixture_id = $1 limit 1", [r.fixture])).rows.length > 0;
        const line = (await db.query<{ minutes: number | null; goals: number | null }>(
          "select minutes, goals from public.fixture_player_stats where fixture_id = $1 and player_af_id = $2", [r.fixture, r.player],
        )).rows[0];
        player = known ? (line ?? null) : undefined;
      }
    }
    const result = settleSpecial(r, r.status, totals, player);
    if (result === "pending") continue;
    await db.query("update public.special_selections set result = $2, settled_at = $3 where id = $1", [r.id, result, now.toISOString()]);
    settled++;
  }
  return settled;
}
