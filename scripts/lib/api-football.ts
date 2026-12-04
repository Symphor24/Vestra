import { z } from "zod";
import { getWithRetry, HttpError } from "./http.ts";

export interface AfFixture {
  id: number;
  date: string;
  leagueId: number;
  season: number;
  home: string;
  away: string;
  homeId: number;
  awayId: number;
  homeLogo: string | null;
  awayLogo: string | null;
  status: string;
  /** Score after 90 minutes (what bookmakers settle on); null until played. */
  fullTime: { home: number | null; away: number | null };
}
export interface AfOdds {
  fixtureId: number;
  update: string;
  bookmakers: { name: string; bets: { id: number; values: { value: string; odd: string }[] }[] }[];
}
interface VenueRecord { played: number; win: number; draw: number; lose: number; goalsFor: number; goalsAgainst: number }
export interface AfStanding {
  teamId: number;
  team: string;
  rank: number;
  points: number;
  /** Teams in the same table (group / league phase). */
  tableSize: number;
  /** Last results as API-Football sends them, e.g. "WWDLW". */
  form: string;
  all: VenueRecord;
  home: VenueRecord;
  away: VenueRecord;
}
export interface AfInjury { teamId: number; playerId: number; player: string; type: string }
/** Match statistics of one side; null when the API has no figure (never a guessed 0). */
export interface AfTeamStats { teamId: number; corners: number | null; yellow: number | null; red: number | null; offsides: number | null; shotsOnGoal: number | null; fouls: number | null }
export interface AfPlayerStats { teamId: number; playerId: number; name: string; minutes: number | null; substitute: boolean; shotsOn: number | null; goals: number | null }
export interface AfFixtureDetail { fixture: AfFixture; stats: AfTeamStats[]; players: AfPlayerStats[] }

export interface ApiFootball {
  fixtures(date: string): Promise<AfFixture[]>;
  /** One page of a league's odds for one day (API pages hold ~10 fixtures). */
  leagueOdds(league: number, season: number, date: string, page: number): Promise<{ items: AfOdds[]; totalPages: number }>;
  standings(league: number, season: number): Promise<AfStanding[]>;
  injuries(fixtureId: number): Promise<AfInjury[]>;
  headToHead(teamA: number, teamB: number, last: number): Promise<AfFixture[]>;
  fixturesRange(league: number, season: number, from: string, to: string): Promise<AfFixture[]>;
  /** Up to 20 fixtures in one call, with their statistics and player lines. */
  fixtureDetails(ids: number[]): Promise<AfFixtureDetail[]>;
  /** Every finished fixture of a league's season (one call). */
  finishedFixtures(league: number, season: number): Promise<AfFixture[]>;
}

// Allowed competitions live in the DB (competitions.af_league_id): national cups and friendlies are
// never listed there, so they are excluded by construction.
export const UEFA_LEAGUES = [2, 3, 848];

const Envelope = z.object({
  errors: z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]),
  response: z.array(z.unknown()),
  paging: z.object({ current: z.number(), total: z.number() }).optional(),
});
const Team = z.object({ id: z.number(), name: z.string(), logo: z.string().nullish() });
const Goals = z.object({ home: z.number().nullable(), away: z.number().nullable() });
const Fixture = z.object({
  fixture: z.object({ id: z.number(), date: z.string(), status: z.object({ short: z.string().nullable() }) }),
  league: z.object({ id: z.number(), season: z.number() }),
  teams: z.object({ home: Team, away: Team }),
  score: z.object({ fulltime: Goals }).optional(),
});
const text = z.union([z.string(), z.number()]).transform(String);
const Odds = z.object({
  fixture: z.object({ id: z.number() }),
  update: z.string(),
  bookmakers: z.array(z.object({
    name: z.string(),
    // Some bets (exact goals…) send numbers; only strings are used downstream.
    bets: z.array(z.object({ id: z.number(), values: z.array(z.object({ value: text, odd: text })) })),
  })),
});
const Record_ = z.object({
  played: z.number().nullable(), win: z.number().nullable(), draw: z.number().nullable(), lose: z.number().nullable(),
  goals: z.object({ for: z.number().nullable(), against: z.number().nullable() }),
});
const Standings = z.object({
  league: z.object({
    standings: z.array(z.array(z.object({
      rank: z.number(), points: z.number(), form: z.string().nullable(),
      team: z.object({ id: z.number(), name: z.string() }),
      all: Record_, home: Record_, away: Record_,
    }))),
  }),
});
const num = z.union([z.number(), z.string()]).nullable().optional();
const Detail = Fixture.extend({
  statistics: z.array(z.object({ team: z.object({ id: z.number() }), statistics: z.array(z.object({ type: z.string(), value: num })) })).default([]),
  players: z.array(z.object({
    team: z.object({ id: z.number() }),
    players: z.array(z.object({
      player: z.object({ id: z.number(), name: z.string() }),
      statistics: z.array(z.object({
        games: z.object({ minutes: z.number().nullable(), substitute: z.boolean().nullable().optional() }),
        shots: z.object({ on: z.number().nullable() }).optional(),
        goals: z.object({ total: z.number().nullable() }).optional(),
      })),
    })),
  })).default([]),
});
const Injury = z.object({ player: z.object({ id: z.number(), name: z.string(), type: z.string() }), team: z.object({ id: z.number() }) });

/** The API answered 200 with an `errors` payload (rateLimit → status 429): retrying only burns requests. */
export class AfApiError extends HttpError {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const venue = (r: z.infer<typeof Record_>) => ({
  played: r.played ?? 0, win: r.win ?? 0, draw: r.draw ?? 0, lose: r.lose ?? 0, goalsFor: r.goals.for ?? 0, goalsAgainst: r.goals.against ?? 0,
});

/**
 * Pro plan: 7 500 requests/day, ~300/minute. A short pause between calls stays under the minute limit;
 * a rate-limit answer is retried once after `retryMs`, then reported.
 */
export function apiFootball(key: string, fetchImpl: typeof fetch = fetch, sleepMs = 250, retryMs = 10_000): ApiFootball {
  let first = true;
  async function get(path: string, retried = false): Promise<{ response: unknown[]; totalPages: number }> {
    if (!first) await sleep(sleepMs);
    first = false;
    const res = await getWithRetry(`https://v3.football.api-sports.io${path}`, { headers: { "x-apisports-key": key } }, { fetchImpl, attempts: 1 });
    const parsed = Envelope.safeParse(await res.json());
    if (!parsed.success) throw new Error(`Réponse API-Football inattendue pour ${path.split("?")[0]} : ${parsed.error.issues[0]?.message}`);
    const { errors } = parsed.data;
    if (Array.isArray(errors) ? errors.length : Object.keys(errors).length) {
      const rateLimited = !Array.isArray(errors) && "rateLimit" in errors;
      if (rateLimited && !retried) {
        await sleep(retryMs);
        return get(path, true);
      }
      throw new AfApiError(rateLimited ? 429 : 200, `API-Football : ${JSON.stringify(errors)}`);
    }
    return { response: parsed.data.response, totalPages: parsed.data.paging?.total ?? 1 };
  }
  const parse = <T extends z.ZodType>(schema: T, data: unknown, what: string): z.infer<T> => {
    const r = schema.safeParse(data);
    if (!r.success) throw new Error(`Réponse API-Football inattendue (${what}) : ${r.error.issues[0]?.message}`);
    return r.data;
  };
  const toFixture = (f: z.infer<typeof Fixture>): AfFixture => ({
      id: f.fixture.id, date: f.fixture.date, leagueId: f.league.id, season: f.league.season,
      home: f.teams.home.name, away: f.teams.away.name, homeId: f.teams.home.id, awayId: f.teams.away.id,
      homeLogo: f.teams.home.logo ?? null, awayLogo: f.teams.away.logo ?? null,
      status: f.fixture.status.short ?? "",
      fullTime: f.score?.fulltime ?? { home: null, away: null },
  });
  const fixtureList = async (path: string): Promise<AfFixture[]> => parse(z.array(Fixture), (await get(path)).response, "fixtures").map(toFixture);
  // "Yellow Cards" can be null when there were none: only a whole missing block means "unknown".
  const stat = (list: { type: string; value?: number | string | null }[], type: string) => {
    const v = list.find((x) => x.type === type)?.value;
    return typeof v === "number" ? v : list.length ? 0 : null;
  };

  return {
    fixtures: (date) => fixtureList(`/fixtures?date=${date}`),
    async leagueOdds(league, season, date, page) {
      const { response, totalPages } = await get(`/odds?league=${league}&season=${season}&date=${date}&page=${page}`);
      const items = parse(z.array(Odds), response, "odds").map((o) => ({ fixtureId: o.fixture.id, update: o.update, bookmakers: o.bookmakers }));
      return { items, totalPages };
    },
    async standings(league, season) {
      const rows = parse(z.array(Standings), (await get(`/standings?league=${league}&season=${season}`)).response, "standings");
      return rows.flatMap((r) => r.league.standings.flatMap((table) => table.map((s) => ({
        teamId: s.team.id, team: s.team.name, rank: s.rank, points: s.points, tableSize: table.length, form: s.form ?? "",
        all: venue(s.all), home: venue(s.home), away: venue(s.away),
      }))));
    },
    async injuries(fixtureId) {
      return parse(z.array(Injury), (await get(`/injuries?fixture=${fixtureId}`)).response, "injuries")
        .map((i) => ({ teamId: i.team.id, playerId: i.player.id, player: i.player.name, type: i.player.type }));
    },
    headToHead: (a, b, last) => fixtureList(`/fixtures/headtohead?h2h=${a}-${b}&last=${last}`),
    fixturesRange: (league, season, from, to) => fixtureList(`/fixtures?league=${league}&season=${season}&from=${from}&to=${to}`),
    async fixtureDetails(ids) {
      if (ids.length > 20) throw new Error("API-Football : 20 matchs au plus par appel");
      return parse(z.array(Detail), (await get(`/fixtures?ids=${ids.join("-")}`)).response, "fixtures").map((f) => ({
        fixture: toFixture(f),
        stats: f.statistics.map(({ team, statistics: l }) => ({
          teamId: team.id, corners: stat(l, "Corner Kicks"), yellow: stat(l, "Yellow Cards"), red: stat(l, "Red Cards"),
          offsides: stat(l, "Offsides"), shotsOnGoal: stat(l, "Shots on Goal"), fouls: stat(l, "Fouls"),
        })),
        players: f.players.flatMap(({ team, players }) => players.map(({ player, statistics: [s] }) => ({
          teamId: team.id, playerId: player.id, name: player.name, minutes: s?.games.minutes ?? null, substitute: s?.games.substitute ?? false,
          shotsOn: s?.shots?.on ?? null, goals: s?.goals?.total ?? null,
        }))),
      }));
    },
    finishedFixtures: (league, season) => fixtureList(`/fixtures?league=${league}&season=${season}&status=FT-AET-PEN`),
  };
}
