// Usage: node scripts/generate-combos.ts — builds tomorrow's tickets and special selections once, from 13:00 UTC; later runs of the same day change nothing.
// Season statistics need FOOTBALL_DATA_API_KEY (optional): 5 calls, once a day. Without it, legs are priced by the market alone.
// API_FOOTBALL_KEY scores every leg (standings, injuries, head-to-head; ~100 calls) and keeps the solid ones only,
// then prices and scores the special markets (~20 calls).
import { apiFootball } from "./lib/api-football.ts";
import { generateCombos } from "./lib/combos.ts";
import { CombosEnv } from "./lib/env.ts";
import { footballDataSeason } from "./lib/football-data.ts";
import { main } from "./lib/main.ts";
import { afRequestsLeft } from "./lib/markets-ingest.ts";
import { generateSpecials } from "./lib/specials.ts";

await main(
  "generate-combos",
  async (db, now, env) => {
    const af = apiFootball(env.API_FOOTBALL_KEY);
    const combos = await generateCombos(db, now, env.FOOTBALL_DATA_API_KEY ? footballDataSeason(env.FOOTBALL_DATA_API_KEY) : undefined, af);
    // Its own failures are reported, never a reason to lose the day's combos (already stored).
    const specials = await generateSpecials(db, af, now, (await afRequestsLeft(db, now)) - (combos.requests ?? 0));
    return { items: combos.created + specials.created, result: { combos, specials }, credits: (combos.requests ?? 0) + specials.requests };
  },
  CombosEnv,
);
