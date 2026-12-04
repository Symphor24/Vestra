import { MARKET_PICKS, type MarketKey } from "../../src/lib/combos/markets.ts";
import { AfApiError, type AfFixture, type AfOdds, type ApiFootball } from "./api-football.ts";
import type { Db } from "./db.ts";
import type { FdMatch } from "./football-data.ts";
import { HttpError } from "./http.ts";
import { findFixture, type Pending } from "./results.ts";

interface MarketRow { market: MarketKey; pick: string; odds: number }

const H2H: Record<string, string> = { Home: "home", Draw: "draw", Away: "away" };
const DOUBLE: Record<string, string> = { "Home/Draw": "1X", "Home/Away": "12", "Draw/Away": "X2" };
const YES_NO: Record<string, string> = { Yes: "yes", No: "no" };
// Namespaced in the DB: The Odds API also stores bookmakers (e.g. pinnacle) and the two must never mix.
const AF_PREFIX = "af:";
const BET_IDS = [1, 5, 8, 12];

/** Our rows for one bookmaker; a market is kept only when every one of its picks is priced. */
export function marketRows(o: AfOdds, bookmaker: string): MarketRow[] {
  const book = o.bookmakers.find((b) => AF_PREFIX + b.name.toLowerCase() === bookmaker);
  if (!book) return [];
  const found = new Map<MarketKey, Record<string, number>>();
  const add = (market: MarketKey, pick: string | undefined, odd: string) => {
    const odds = Number(odd);
    if (pick && Number.isFinite(odds) && odds > 1) found.set(market, { ...found.get(market), [pick]: odds });
  };
  for (const bet of book.bets) {
    for (const { value, odd } of bet.values) {
      if (bet.id === 1) add("h2h", H2H[value], odd);
      else if (bet.id === 12) add("double_chance", DOUBLE[value], odd);
      else if (bet.id === 8) add("btts", YES_NO[value], odd);
      else if (bet.id === 5) {
        const m = /^(Over|Under) (1\.5|2\.5|3\.5)$/.exec(value);
        if (m) add(`totals_${m[2]}` as MarketKey, m[1].toLowerCase(), odd);
      }
    }
  }
  return [...found].flatMap(([market, prices]) =>
    MARKET_PICKS[market].every((p) => prices[p] !== undefined) ? MARKET_PICKS[market].map((pick) => ({ market, pick, odds: prices[pick] })) : [],
  );
}

/** bet365 when it prices all four bets, else the book with the most of them (ties: alphabetical). */
export function pickMarketsBookmaker(o: AfOdds): string | null {
  const scored = o.bookmakers
    .map((b) => ({ name: b.name.toLowerCase(), n: BET_IDS.filter((id) => b.bets.some((x) => x.id === id)).length }))
    .filter((b) => b.n > 0);
  const best = scored.some((b) => b.name === "bet365" && b.n === BET_IDS.length)
    ? "bet365"
    : scored.sort((a, b) => b.n - a.n || a.name.localeCompare(b.name))[0]?.name;
  return best ? AF_PREFIX + best : null;
}

export interface MarketsOutcome {
  fixtures: number;
  linked: number;
  /** Matches of API-Football-only competitions created or refreshed. */
  created: number;
  oddsFetched: number;
  snapshots: number;
  requests: number;
  unmatched: string[];
  errors: string[];
}

const toFd = (f: AfFixture): FdMatch => ({
  id: f.id,
  utcDate: new Date(f.date).toISOString(),
  status: f.status,
  homeTeam: { id: null, name: f.home, shortName: null },
  awayTeam: { id: null, name: f.away, shortName: null },
  score: { fullTime: { home: null, away: null } },
});

/** Every API-Football job draws on the same daily quota (7 500 on Pro; the default keeps a margin). */
export const AF_DAILY_BUDGET = 6000;
const AF_JOBS = ["ingest-markets", "generate-combos", "ingest-results"];

export async function afRequestsLeft(db: Db, now: Date, budget = AF_DAILY_BUDGET): Promise<number> {
  const [{ used }] = (
    await db.query<{ used: number }>(
      `select coalesce(sum(credits_used), 0)::int as used from public.sync_runs
       where job = any($2::text[]) and started_at >= date_trunc('day', $1::timestamptz at time zone 'UTC') at time zone 'UTC'`,
      [now.toISOString(), AF_JOBS],
    )
  ).rows;
  return budget - used;
}

interface Linked { matchId: string; fixtureId: number; leagueId: number; season: number; bookmaker: string | null; afOnly: boolean; label: string }

/** Records API-Football's team ids and crests on our teams (first one wins: af_id is unique). */
async function learnAfTeams(db: Db, f: AfFixture, homeId: string, awayId: string) {
  for (const [id, afId, logo] of [[homeId, f.homeId, f.homeLogo], [awayId, f.awayId, f.awayLogo]] as const) {
    await db.query(
      `update public.teams set af_id = coalesce(af_id, $2), crest_url = coalesce(crest_url, $3)
       where id = $1 and (af_id is not null or not exists (select 1 from public.teams where af_id = $2))`,
      [id, afId, logo],
    );
  }
}

/**
 * Creates (or refreshes) a match of an API-Football-only competition.
 * shortcut: a club already known from The Odds API but whose af_id is not learnt yet gets a second team
 * row the first time it plays in Europe; merge by hand if it shows up.
 */
async function upsertAfMatch(db: Db, competitionId: number, f: AfFixture, now: Date): Promise<string> {
  const teamId = async (afId: number, name: string, logo: string | null) =>
    (await db.query<{ id: string }>(
      `insert into public.teams (af_id, name, short_name, crest_url) values ($1, $2, $2, $3)
       on conflict (af_id) do update set crest_url = coalesce(public.teams.crest_url, excluded.crest_url)
       returning id::text as id`,
      [afId, name, logo],
    )).rows[0].id;
  const home = await teamId(f.homeId, f.home, f.homeLogo);
  const away = await teamId(f.awayId, f.away, f.awayLogo);
  return (await db.query<{ id: string }>(
    `insert into public.matches (external_id, api_football_id, af_season, competition_id, home_team_id, away_team_id, kickoff_at, last_synced_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     on conflict (external_id) do update set
       kickoff_at = excluded.kickoff_at,
       status = case when public.matches.status = 'postponed' and excluded.kickoff_at <> public.matches.kickoff_at
                     then 'scheduled' else public.matches.status end,
       last_synced_at = excluded.last_synced_at
     returning id::text as id`,
    [`af:${f.id}`, f.id, f.season, competitionId, home, away, new Date(f.date).toISOString(), now.toISOString()],
  )).rows[0].id;
}

/**
 * Step 1 of the funnel, at every run (GitHub starts cron jobs hours late, so no time window is
 * reliable): tomorrow's fixtures of the allowed competitions in one call, then their odds with one
 * call per league (more only when the API paginates). Odds-API competitions are linked to their
 * existing matches; API-Football-only ones are created here.
 */
export async function ingestMarkets(db: Db, af: ApiFootball, now: Date, budget = AF_DAILY_BUDGET): Promise<MarketsOutcome> {
  const out: MarketsOutcome = { fixtures: 0, linked: 0, created: 0, oddsFetched: 0, snapshots: 0, requests: 0, unmatched: [], errors: [] };
  const left = await afRequestsLeft(db, now, budget);
  if (left < 1) return out;

  const comps = (
    await db.query<{ id: number; external_id: string; af_league_id: number }>(
      "select id, external_id, af_league_id from public.competitions where is_enabled and af_league_id is not null",
    )
  ).rows;
  const byLeague = new Map(comps.map((c) => [c.af_league_id, c]));

  const tomorrow = new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10);
  let fixtures: AfFixture[];
  out.requests++;
  try {
    fixtures = await af.fixtures(tomorrow);
  } catch (e) {
    out.errors.push((e as Error).message);
    return out;
  }
  fixtures = fixtures.filter((f) => byLeague.has(f.leagueId) && f.status === "NS");
  out.fixtures = fixtures.length;

  const rows = (
    await db.query<Record<string, string | Date | null>>(
      `select m.id::text as id, m.kickoff_at, c.af_league_id::text as league, m.markets_bookmaker,
         h.id::text as h_id, h.name as h_name, a.id::text as a_id, a.name as a_name
       from public.matches m
       join public.competitions c on c.id = m.competition_id
       join public.teams h on h.id = m.home_team_id
       join public.teams a on a.id = m.away_team_id
       where m.status = 'scheduled' and c.af_league_id is not null and c.external_id not like 'af:%'
         and (m.kickoff_at at time zone 'UTC')::date = $1::date
       order by m.kickoff_at`,
      [tomorrow],
    )
  ).rows;

  const linked: Linked[] = [];
  for (const r of rows) {
    const p: Pending = {
      id: String(r.id),
      kickoff: new Date(r.kickoff_at as string),
      code: String(r.league),
      // external_id stays null: the football-data ids we learned mean nothing to API-Football.
      home: { id: String(r.h_id), name: String(r.h_name), external_id: null },
      away: { id: String(r.a_id), name: String(r.a_name), external_id: null },
    };
    const label = `${p.home.name} – ${p.away.name}`;
    const candidates = fixtures.filter((x) => String(x.leagueId) === p.code);
    const fd = findFixture(p, candidates.map(toFd));
    const f = fd && candidates.find((x) => x.id === fd.id)!;
    if (!f) {
      out.unmatched.push(label);
      continue;
    }
    try {
      await db.query("update public.matches set api_football_id = $2, af_season = $3 where id = $1", [p.id, f.id, f.season]);
      await learnAfTeams(db, f, p.home.id, p.away.id);
      linked.push({ matchId: p.id, fixtureId: f.id, leagueId: f.leagueId, season: f.season, bookmaker: r.markets_bookmaker as string | null, afOnly: false, label });
    } catch (e) {
      out.errors.push(`${label} : ${(e as Error).message}`);
    }
  }
  out.linked = linked.length;

  for (const f of fixtures) {
    const comp = byLeague.get(f.leagueId)!;
    if (!comp.external_id.startsWith("af:")) continue;
    const label = `${f.home} – ${f.away}`;
    try {
      const matchId = await upsertAfMatch(db, comp.id, f, now);
      const [{ markets_bookmaker }] = (await db.query<{ markets_bookmaker: string | null }>("select markets_bookmaker from public.matches where id = $1", [matchId])).rows;
      linked.push({ matchId, fixtureId: f.id, leagueId: f.leagueId, season: f.season, bookmaker: markets_bookmaker, afOnly: true, label });
      out.created++;
    } catch (e) {
      out.errors.push(`${label} : ${(e as Error).message}`);
    }
  }

  const byFixture = new Map(linked.map((m) => [m.fixtureId, m]));
  const leagues = [...new Map(linked.map((m) => [`${m.leagueId}/${m.season}`, m])).values()];
  leagues: for (const { leagueId, season } of leagues) {
    for (let page = 1, total = 1; page <= total; page++) {
      if (out.requests >= left) break leagues;
      out.requests++;
      let items: AfOdds[];
      try {
        ({ items, totalPages: total } = await af.leagueOdds(leagueId, season, tomorrow, page));
      } catch (e) {
        out.errors.push(`Ligue ${leagueId} : ${(e as Error).message}`);
        if (e instanceof AfApiError || (e as HttpError).status === 429) break leagues; // the next calls would fail too (plan error, quota)
        continue leagues;
      }
      for (const odds of items) {
        const m = byFixture.get(odds.fixtureId);
        if (!m) continue;
        try {
          out.oddsFetched++;
          out.snapshots += await saveOdds(db, m, odds, now);
        } catch (e) {
          out.errors.push(`${m.label} : ${(e as Error).message}`);
        }
      }
    }
  }
  return out;
}

async function saveOdds(db: Db, m: Linked, odds: AfOdds, now: Date): Promise<number> {
  const bookmaker = m.bookmaker ?? pickMarketsBookmaker(odds);
  if (!bookmaker) return 0;
  if (!m.bookmaker) {
    // API-Football-only matches have no The Odds API price: their charts use the same book.
    await db.query(
      `update public.matches set markets_bookmaker = $2, reference_bookmaker = case when $3 then $2 else reference_bookmaker end where id = $1`,
      [m.matchId, bookmaker, m.afOnly],
    );
    m.bookmaker = bookmaker;
  }
  const prices = marketRows(odds, bookmaker);
  if (prices.length === 0) return 0;
  if (m.afOnly) await db.query("update public.matches set reference_seen_at = $2 where id = $1", [m.matchId, now.toISOString()]);
  const inserted = await db.query(
    `insert into public.odds_snapshots (match_id, bookmaker, market_key, selection_key, odds_value, observed_at)
     select $1, $2, m, p, o, $3 from unnest($4::text[], $5::text[], $6::numeric[]) as x(m, p, o)
     on conflict do nothing
     returning 1`,
    [m.matchId, bookmaker, odds.update, prices.map((x) => x.market), prices.map((x) => x.pick), prices.map((x) => x.odds)],
  );
  return inserted.rows.length;
}
