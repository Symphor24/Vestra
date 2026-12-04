// Usage: node scripts/ingest-markets.ts — tomorrow's fixtures and multi-market odds from API-Football (Pro plan).
// Another day: node scripts/ingest-markets.ts --day=2026-12-04
import { apiFootball } from "./lib/api-football.ts";
import { MarketsEnv } from "./lib/env.ts";
import { dayArg, main } from "./lib/main.ts";
import { AF_DAILY_BUDGET, ingestMarkets } from "./lib/markets-ingest.ts";

await main(
  "ingest-markets",
  async (db, now, env) => {
    const result = await ingestMarkets(db, apiFootball(env.API_FOOTBALL_KEY), now, AF_DAILY_BUDGET, dayArg());
    // Provider failures fail the run (visible in GitHub) but keep the requests spent on record; unmatched fixtures are only reported.
    return { items: result.snapshots, result, credits: result.requests, error: result.errors.join("\n") || undefined };
  },
  MarketsEnv,
);
