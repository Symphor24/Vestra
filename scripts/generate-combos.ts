// Usage: node scripts/generate-combos.ts — builds tomorrow's tickets and special selections once, from 13:00 UTC; later runs of the same day change nothing.
// Before 13:00 UTC it catches up today (and on Tuesday the week) when the previous afternoon runs never came.
// Another day (e.g. today, matches starting within 30 min left out): node scripts/generate-combos.ts --day=2026-12-04
// Season statistics need FOOTBALL_DATA_API_KEY (optional): 5 calls, once a day. Without it, legs are priced by the market alone.
// API_FOOTBALL_KEY scores every leg (standings, injuries, head-to-head; ~100 calls) and keeps the solid ones only,
// then prices and scores the special markets (~20 calls), and builds the poker tickets (~1 000 to ~20 000) from both.
// On Mondays it also prices the next 7 days (~150 calls) for the week's tickets (~10 to ~2 000).
import { apiFootball } from "./lib/api-football.ts";
import { generateCombos } from "./lib/combos.ts";
import { CombosEnv } from "./lib/env.ts";
import { footballDataSeason } from "./lib/football-data.ts";
import { dayArg, main } from "./lib/main.ts";
import { afRequestsLeft } from "./lib/markets-ingest.ts";
import { classicPokerLegs, generatePoker } from "./lib/poker.ts";
import { generateSpecials } from "./lib/specials.ts";
import { generateWeekTickets } from "./lib/week.ts";
import type { PokerSelection, Selection } from "../src/lib/combos/tiers.ts";

await main(
  "generate-combos",
  async (db, now, env) => {
    const af = apiFootball(env.API_FOOTBALL_KEY);
    const day = dayArg();
    const scored: Selection[] = [];
    const combos = await generateCombos(db, now, env.FOOTBALL_DATA_API_KEY ? footballDataSeason(env.FOOTBALL_DATA_API_KEY) : undefined, af, day, scored);
    // Another day (--day) is a one-off catch-up of combos: special markets keep their daily run for tomorrow.
    // Their own failures are reported, never a reason to lose the day's combos (already stored).
    const confirmed: PokerSelection[] = [];
    const specials = day ? null : await generateSpecials(db, af, now, (await afRequestsLeft(db, now)) - (combos.requests ?? 0), confirmed);
    // Needs both pools of the same run: on a catch-up (--day) or a day already generated there is nothing to build from.
    const poker = day || !scored.length ? null : await generatePoker(db, combos.day, now, [...classicPokerLegs(scored), ...confirmed]);
    const week = day ? null : await generateWeekTickets(db, af, now);
    return {
      items: combos.created + (specials?.created ?? 0) + (poker?.created ?? 0) + (week?.created ?? 0),
      result: { combos, specials, poker, week },
      credits: (combos.requests ?? 0) + (specials?.requests ?? 0) + (week?.requests ?? 0),
    };
  },
  CombosEnv,
);
