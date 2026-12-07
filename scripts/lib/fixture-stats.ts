import { AfApiError, type AfFixtureDetail, type ApiFootball } from "./api-football.ts";
import { cachedForDay } from "./af-cache.ts";
import type { Db } from "./db.ts";
import type { HttpError } from "./http.ts";

/** Stores both sides' statistics and every player line of a finished fixture (idempotent). */
export async function saveFixtureStats(db: Db, d: AfFixtureDetail): Promise<void> {
  const f = d.fixture;
  if (f.fullTime.home === null || f.fullTime.away === null) return; // not played yet: retried next run
  const kickoff = new Date(f.date).toISOString();
  // A league without statistics coverage still gets its rows (null figures), so it is not fetched again.
  for (const [teamId, opponent, home] of [[f.homeId, f.awayId, true], [f.awayId, f.homeId, false]] as const) {
    const s = d.stats.find((x) => x.teamId === teamId);
    await db.query(
      `insert into public.fixture_team_stats (fixture_id, team_af_id, opponent_af_id, league, kickoff_at, is_home, goals_for, goals_against,
         corners, yellow, red, offsides, shots_on_goal, fouls)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       on conflict (fixture_id, team_af_id) do nothing`,
      [f.id, teamId, opponent, f.leagueId, kickoff, home,
        home ? f.fullTime.home : f.fullTime.away, home ? f.fullTime.away : f.fullTime.home,
        s?.corners ?? null, s?.yellow ?? null, s?.red ?? null, s?.offsides ?? null, s?.shotsOnGoal ?? null, s?.fouls ?? null],
    );
  }
  if (!d.players.length) return;
  // postgres.js types a JS boolean array as a single boolean ("cannot cast type boolean to boolean[]"): sent as text.
  await db.query(
    `insert into public.fixture_player_stats (fixture_id, player_af_id, team_af_id, name, kickoff_at, minutes, substitute, shots_on, goals)
     select $1, p, t, n, $2, m, s, so, g
     from unnest($3::bigint[], $4::bigint[], $5::text[], $6::smallint[], $7::text[]::boolean[], $8::smallint[], $9::smallint[]) as x(p, t, n, m, s, so, g)
     on conflict (fixture_id, player_af_id) do nothing`,
    [f.id, kickoff, d.players.map((p) => p.playerId), d.players.map((p) => p.teamId), d.players.map((p) => p.name),
      d.players.map((p) => p.minutes), d.players.map((p) => String(p.substitute)), d.players.map((p) => p.shotsOn), d.players.map((p) => p.goals)],
  );
}

class BudgetSpent extends Error {}

export interface StatsOutcome { stored: number; requests: number; errors: string[] }

/**
 * Builds the history special markets are scored on: the season's finished fixtures of every allowed
 * competition (one list call per league and day, cached), then the ones not stored yet, 20 per call.
 * The first run backfills the season (~100–250 calls); later runs only fetch the previous days.
 */
export async function collectStats(db: Db, af: ApiFootball, now: Date, budget: number): Promise<StatsOutcome> {
  const out: StatsOutcome = { stored: 0, requests: 0, errors: [] };
  // The season of a league = the latest one seen on its matches.
  const leagues = (
    await db.query<{ league: number; season: number }>(
      `select c.af_league_id as league, max(m.af_season)::int as season
       from public.competitions c join public.matches m on m.competition_id = c.id
       where c.is_enabled and c.af_league_id is not null and m.af_season is not null
       group by c.af_league_id order by c.af_league_id`,
    )
  ).rows;
  const stop = (e: unknown) => e instanceof AfApiError || (e as HttpError).status === 429;

  for (const { league, season } of leagues) {
    let ids: number[];
    try {
      ids = await cachedForDay(db, `finished:${league}:${season}`, now, async () => {
        if (out.requests >= budget) throw new BudgetSpent();
        out.requests++;
        return (await af.finishedFixtures(league, season)).map((f) => f.id);
      });
    } catch (e) {
      if (e instanceof BudgetSpent) break;
      out.errors.push(`Ligue ${league} : ${(e as Error).message}`);
      if (stop(e)) break;
      continue;
    }
    const known = new Set(
      (await db.query<{ id: string }>("select distinct fixture_id::text as id from public.fixture_team_stats where fixture_id = any($1::bigint[])", [ids])).rows.map((r) => Number(r.id)),
    );
    const missing = ids.filter((id) => !known.has(id));
    for (let i = 0; i < missing.length; i += 20) {
      if (out.requests >= budget) return out;
      out.requests++;
      try {
        for (const d of await af.fixtureDetails(missing.slice(i, i + 20))) {
          await saveFixtureStats(db, d);
          out.stored++;
        }
      } catch (e) {
        out.errors.push(`Ligue ${league} : ${(e as Error).message}`);
        if (stop(e)) return out;
      }
    }
  }
  return out;
}
