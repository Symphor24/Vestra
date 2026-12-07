import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { connect } from "../../scripts/lib/db";
import { saveFixtureStats } from "../../scripts/lib/fixture-stats";

// PGlite accepts parameters that postgres.js + a real server reject (2026-12: a boolean[] cast blocked settlement
// for 3 days). These tests go through the production driver, inside a transaction that is always rolled back.
if (!process.env.DATABASE_URL && existsSync(".env.local")) process.loadEnvFile(".env.local");
const url = process.env.DATABASE_URL;

describe.skipIf(!url)("production driver on the real database (rolled back)", () => {
  it("stores a finished fixture's team and player statistics", async () => {
    const db = connect(url!);
    try {
      await db.query("begin"); // allowed with postgres.js: connect() uses a single connection
      await saveFixtureStats(db, {
        fixture: {
          id: -1, date: "2026-12-06T14:00:00Z", leagueId: -1, season: 2026, home: "Test Home", away: "Test Away",
          homeId: -10, awayId: -20, homeLogo: null, awayLogo: null, status: "FT", fullTime: { home: 2, away: 1 },
        },
        stats: [{ teamId: -10, corners: 5, yellow: 1, red: 0, offsides: 2, shotsOnGoal: 4, fouls: 10 }],
        players: [
          { teamId: -10, playerId: -100, name: "Starter", minutes: 90, substitute: false, shotsOn: 2, goals: 1 },
          { teamId: -20, playerId: -200, name: "Sub", minutes: 20, substitute: true, shotsOn: 0, goals: 0 },
        ],
      });
      const { rows } = await db.query<{ name: string; substitute: boolean }>(
        "select name, substitute from public.fixture_player_stats where fixture_id = -1 order by name",
      );
      expect(rows).toEqual([{ name: "Starter", substitute: false }, { name: "Sub", substitute: true }]);
      expect((await db.query("select 1 from public.fixture_team_stats where fixture_id = -1")).rows).toHaveLength(2);
    } finally {
      await db.query("rollback");
      await db.close();
    }
  });
});
