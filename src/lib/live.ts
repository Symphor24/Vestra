import { cacheLife } from "next/cache";
import { connection } from "next/server";
import { z } from "zod";
import { toResults, type Result } from "@/lib/stats";

// Server-side only, the keys never reach the browser. Live scores: API-Football (football-data's free plan
// updates them hours late). Season results and head-to-head: football-data.org.

/** Same names as supabase/seed.sql, so a league reads the same on every screen. */
export const LEAGUES: Record<string, string> = {
  PL: "Premier League",
  PD: "LaLiga",
  SA: "Serie A",
  BL1: "Bundesliga",
  FL1: "Ligue 1",
};

/** API-Football league id → our league code. */
const AF_LEAGUES: Record<number, string> = { 39: "PL", 140: "PD", 135: "SA", 78: "BL1", 61: "FL1" };

// shortcut: hand-picked most-followed clubs (API-Football ids), revisit if users ask for another notion of "popular".
const POPULAR_TEAM_IDS = new Set([
  42, 49, 40, 50, 33, 47, // Arsenal, Chelsea, Liverpool, Man City, Man United, Tottenham
  530, 529, 541, // Atlético, Barça, Real Madrid
  489, 505, 496, 492, // Milan, Inter, Juventus, Napoli
  165, 157, // Dortmund, Bayern
  81, 85, // Marseille, PSG
]);

export type LiveState = "live" | "paused" | "scheduled" | "finished" | "off";

const PLAYING: [LiveState, string] = ["live", "IN_PLAY"];
const PAUSED: [LiveState, string] = ["paused", "PAUSED"];
const SCHEDULED: [LiveState, string] = ["scheduled", "SCHEDULED"];
const FINISHED: [LiveState, string] = ["finished", "FINISHED"];
/** API-Football status → state, and the status name the labels and the ticket settlement read. */
const STATE: Record<string, [LiveState, string]> = {
  "1H": PLAYING, "2H": PLAYING, ET: PLAYING, P: PLAYING, LIVE: PLAYING,
  HT: PAUSED, BT: PAUSED,
  NS: SCHEDULED, TBD: SCHEDULED,
  FT: FINISHED, AET: FINISHED, PEN: FINISHED, AWD: FINISHED, WO: FINISHED,
  PST: ["off", "POSTPONED"],
  SUSP: ["off", "SUSPENDED"], INT: ["off", "SUSPENDED"],
  // Abandoned counts as cancelled, as in scripts/lib/results.ts.
  CANC: ["off", "CANCELLED"], ABD: ["off", "CANCELLED"],
};

const afTeam = z.object({ id: z.number(), name: z.string(), logo: z.string().nullish() });
const goals = z.object({ home: z.number().nullable(), away: z.number().nullable() });
const AfResponse = z.object({
  errors: z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]),
  response: z.array(
    z.object({
      fixture: z.object({ id: z.number(), date: z.string(), status: z.object({ short: z.string().nullable(), elapsed: z.number().nullish(), extra: z.number().nullish() }) }),
      league: z.object({ id: z.number() }),
      teams: z.object({ home: afTeam, away: afTeam }),
      goals,
      score: z.object({ fulltime: goals }),
    }),
  ),
});

export interface LiveTeam {
  name: string;
  crest: string | null;
  score: number | null;
}

export interface LiveMatch {
  /** API-Football fixture id. */
  id: string;
  league: string;
  kickoffAt: string;
  state: LiveState;
  /** Detailed status, shown when `state` is "off" (reporté, suspendu…). */
  status: string;
  /** "43", or "90+3" in stoppage time; null unless the ball is in play. */
  minute: string | null;
  home: LiveTeam;
  away: LiveTeam;
  popular: boolean;
}

export interface LiveBoard {
  fetchedAt: string;
  liveCount: number;
  popular: LiveMatch[];
  leagues: { code: string; name: string; matches: LiveMatch[] }[];
}

// Live first, then upcoming, then finished, then postponed; kickoff order within each.
const RANK: Record<LiveState, number> = { live: 0, paused: 0, scheduled: 1, finished: 2, off: 3 };
const byInterest = (a: LiveMatch, b: LiveMatch) => RANK[a.state] - RANK[b.state] || a.kickoffAt.localeCompare(b.kickoffAt);

/** Pure: validates the provider payload and arranges it for the screen. */
export function buildBoard(json: unknown, fetchedAt: string): LiveBoard {
  const { errors, response } = AfResponse.parse(json);
  // API-Football reports quota and key problems with HTTP 200.
  if (Object.keys(errors).length) throw new Error(`API-Football : ${JSON.stringify(errors)}`);
  const matches: LiveMatch[] = response
    .filter((f) => f.league.id in AF_LEAGUES)
    .map(({ fixture, league, teams, goals: running, score }) => {
      const { elapsed, extra } = fixture.status;
      const short = fixture.status.short ?? "";
      const [state, status] = STATE[short] ?? ["off", short];
      // Bets settle on 90 minutes: extra time of a play-off must not count.
      const side = (s: "home" | "away") => ({ name: teams[s].name, crest: teams[s].logo ?? null, score: score.fulltime[s] ?? running[s] });
      return {
        id: String(fixture.id),
        league: AF_LEAGUES[league.id],
        kickoffAt: new Date(fixture.date).toISOString(),
        state,
        status,
        minute: state === "live" && elapsed ? `${elapsed}${extra ? `+${extra}` : ""}` : null,
        home: side("home"),
        away: side("away"),
        popular: POPULAR_TEAM_IDS.has(teams.home.id) || POPULAR_TEAM_IDS.has(teams.away.id),
      };
    })
    .sort(byInterest);
  return {
    fetchedAt,
    liveCount: matches.filter((m) => m.state === "live" || m.state === "paused").length,
    popular: matches.filter((m) => m.popular),
    leagues: Object.entries(LEAGUES)
      .map(([code, name]) => ({ code, name, matches: matches.filter((m) => m.league === code) }))
      .filter((l) => l.matches.length > 0),
  };
}

async function fdGet(path: string): Promise<unknown> {
  const res = await fetch(`https://api.football-data.org/v4/${path}`, {
    headers: { "X-Auth-Token": process.env.FOOTBALL_DATA_API_KEY! },
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`football-data ${res.status}`);
  return res.json();
}

/** Today's matches (UTC day), cached one minute. Null when the key is missing or the provider fails. */
export async function getLiveBoard(): Promise<LiveBoard | null> {
  await connection(); // never prerendered, or the first visitor gets the scores of deploy day
  if (!process.env.API_FOOTBALL_KEY) return null;
  return cachedLiveBoard().catch(() => null); // already logged
}

// remote: one entry shared by every server instance, so about 1 440 of the plan's 7 500 daily requests.
// Throws on failure, so an outage is never cached.
async function cachedLiveBoard(): Promise<LiveBoard> {
  "use cache: remote";
  // expire right after revalidate: Vercel suspends the function once the page is sent, so a background
  // refresh hangs until the next visit and times out. The refresh must happen within a request.
  cacheLife({ stale: 30, revalidate: 60, expire: 61 });
  const now = new Date().toISOString();
  try {
    const res = await fetch(`https://v3.football.api-sports.io/fixtures?date=${now.slice(0, 10)}`, {
      headers: { "x-apisports-key": process.env.API_FOOTBALL_KEY! },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) throw new Error(`API-Football ${res.status}`);
    return buildBoard(await res.json(), now);
  } catch (e) {
    console.error("[live]", e); // logged here: Next hides the message of errors leaving a cached function
    throw e;
  }
}

/** football-data code of a league, from the name shared with seed.sql. */
export const leagueCode = (name: string) => Object.keys(LEAGUES).find((c) => LEAGUES[c] === name) ?? null;

const fdTeam = z.object({ id: z.number().nullable(), name: z.string().nullable(), shortName: z.string().nullable() });
const fdResult = z.object({
  utcDate: z.string(),
  status: z.string(),
  homeTeam: fdTeam,
  awayTeam: fdTeam,
  score: z.object({ fullTime: z.object({ home: z.number().nullable(), away: z.number().nullable() }) }),
});
const FdResults = z.object({ matches: z.array(fdResult) });

// Cached functions throw on failure, so an outage is never cached; the wrappers turn it into null.
async function seasonResults(code: string) {
  "use cache";
  cacheLife("hours");
  return toResults(FdResults.parse(await fdGet(`competitions/${encodeURIComponent(code)}/matches?status=FINISHED`)).matches);
}

async function headToHead(fdMatchId: string) {
  "use cache";
  cacheLife("days");
  return FdResults.parse(await fdGet(`matches/${encodeURIComponent(fdMatchId)}/head2head?limit=10`))
    .matches.filter((m) => m.status === "FINISHED")
    .map((m) => ({
      utcDate: m.utcDate,
      home: m.homeTeam.shortName ?? m.homeTeam.name ?? "?",
      away: m.awayTeam.shortName ?? m.awayTeam.name ?? "?",
      homeGoals: m.score.fullTime.home,
      awayGoals: m.score.fullTime.away,
    }))
    .sort((a, b) => b.utcDate.localeCompare(a.utcDate));
}

export type HeadToHead = Awaited<ReturnType<typeof headToHead>>;

/** Finished matches of the league's current season (one call per league and hour), or null. */
export async function getSeasonResults(code: string): Promise<Result[] | null> {
  if (!process.env.FOOTBALL_DATA_API_KEY) return null;
  return seasonResults(code).catch((e) => (console.error("[stats]", e), null));
}

/** Last meetings of the two teams, all competitions, most recent first; null when unavailable. */
export async function getHeadToHead(fdMatchId: string): Promise<HeadToHead | null> {
  if (!process.env.FOOTBALL_DATA_API_KEY) return null;
  return headToHead(fdMatchId).catch((e) => (console.error("[stats]", e), null));
}
