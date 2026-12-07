// Usage: node scripts/ingest-results.ts — records final scores and postponements (football-data.org, and API-Football for
// the competitions only it covers), links upcoming matches, settles combos.
import { apiFootball } from "./lib/api-football.ts";
import { collectStats } from "./lib/fixture-stats.ts";
import { afRequestsLeft } from "./lib/markets-ingest.ts";
import { ResultsEnv } from "./lib/env.ts";
import { footballData } from "./lib/football-data.ts";
import { main } from "./lib/main.ts";
import { ingestAfResults, ingestResults } from "./lib/results.ts";
import { settleTickets } from "./lib/settle-tickets.ts";
import { settleSpecials } from "./lib/specials.ts";

// Keeps one run short (~2 min at 4 calls/s) while the season history is first backfilled.
const STATS_CALLS_PER_RUN = 400;

await main(
  "ingest-results",
  async (db, now, env) => {
    const fd = await ingestResults(db, footballData(env.FOOTBALL_DATA_API_KEY), now);
    const client = apiFootball(env.API_FOOTBALL_KEY);
    const af = await ingestAfResults(db, client, now);
    // Statistics history for the special markets, also what settles them.
    const stats = await collectStats(db, client, now, Math.min(STATS_CALLS_PER_RUN, (await afRequestsLeft(db, now)) - af.requests));
    // Settlement only reads the DB: a failing league must not block it. Provider failures still fail the run (visible in GitHub).
    // Specials first: poker tickets take their special-market legs' results from them.
    const specials = await settleSpecials(db, now);
    const settled = await settleTickets(db, now);
    const errors = [...fd.errors, ...af.errors, ...stats.errors];
    return {
      items: fd.finished + fd.postponedOrCancelled + af.finished + af.postponedOrCancelled + settled.legs + specials,
      result: { footballData: fd, apiFootball: af, stats, settled, specials },
      credits: af.requests + stats.requests,
      error: errors.join("\n") || undefined,
    };
  },
  ResultsEnv,
);
