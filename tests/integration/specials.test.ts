import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import type { AfFixture, AfFixtureDetail } from "../../scripts/lib/api-football";
import { collectStats } from "../../scripts/lib/fixture-stats";
import { ingestMarkets } from "../../scripts/lib/markets-ingest";
import { ingestAfResults } from "../../scripts/lib/results";
import { generateSpecials, settleSpecials } from "../../scripts/lib/specials";
import { afFixture, afOdds, BETS, book, fakeAf } from "./af-fixtures";
import { freshDb } from "./setup-db";

const NOW = new Date("2026-10-25T13:30:00Z");
const DAY = "2026-10-26";
const STRONG = 1001, WEAK = 2001, STRIKER = 77;

// Tomorrow: 1001 hosts 2001 (Eredivisie); 3001 – 3002 has no history at all.
const tomorrow = [afFixture(501, `${DAY}T12:30:00Z`, "Strong", "Weak", STRONG, WEAK, 88), afFixture(504, `${DAY}T19:00:00Z`, "Mid A", "Mid B", 3001, 3002, 88)];

// Ten past matches each: 1001 wins 7 corners and concedes 4, 2001 wins 5 and concedes 6; the striker scores in most.
const past: AfFixtureDetail[] = [STRONG, WEAK].flatMap((team, t) =>
  Array.from({ length: 10 }, (_, k) => {
    const home = k % 2 === 0;
    const other = 9000 + t * 100 + k;
    const fixture: AfFixture = {
      ...afFixture(7000 + t * 100 + k, `2026-10-${String(10 + k).padStart(2, "0")}T15:00:00Z`, "x", "y", home ? team : other, home ? other : team, 88),
      status: "FT", fullTime: { home: 1, away: 1 },
    };
    const own = team === STRONG ? { corners: 7, against: 4 } : { corners: 5, against: 6 };
    const stats = [
      { teamId: team, corners: own.corners, yellow: 1, red: 0, offsides: 2, shotsOnGoal: 5, fouls: 11 },
      { teamId: other, corners: own.against, yellow: 2, red: 0, offsides: 1, shotsOnGoal: 3, fouls: 12 },
    ];
    const players = team === STRONG ? [{ teamId: STRONG, playerId: STRIKER, name: "B. Striker", minutes: 90, substitute: false, shotsOn: 3, goals: k % 5 === 4 ? 0 : k % 3 ? 1 : 2 }] : [];
    return { fixture, stats, players };
  }),
);

const specialBets = [
  { id: 45, values: [["Over 8.5", "1.60"], ["Under 8.5", "2.30"], ["Over 11.5", "2.40"], ["Under 11.5", "1.55"]].map(([value, odd]) => ({ value, odd })) },
  { id: 92, values: [["Bruno Striker", "1.60"], ["Unknown Player", "3.00"]].map(([value, odd]) => ({ value, odd })) },
];
const odds = (id: number) => afOdds(id, [book("Bet365", [...Object.values(BETS), ...specialBets])]);

let db: PGlite;
beforeEach(async () => {
  db = await freshDb();
  await ingestMarkets(db, fakeAf({ fixtureList: tomorrow, odds }).af, NOW);
});

const withHistory = (extra: Parameters<typeof fakeAf>[0] = {}) =>
  fakeAf({
    ...extra,
    fixtureList: tomorrow,
    odds,
    finishedFixtures: async () => past.map((d) => d.fixture),
    fixtureDetails: async (ids) => past.filter((d) => ids.includes(d.fixture.id)),
  });

describe("special markets", () => {
  it("backfills the season's statistics once, 20 fixtures per call", async () => {
    const { af, calls } = withHistory();
    const r = await collectStats(db, af, NOW, 100);
    expect(r).toMatchObject({ stored: 20, requests: 2, errors: [] });
    expect(calls).toMatchObject({ finished: 1, ids: 1 });
    expect((await collectStats(db, af, NOW, 100)).requests).toBe(0); // cached list, nothing missing
  });

  it("publishes the solid lines and scorers only, and skips what lacks odds or history", async () => {
    const { af, calls } = withHistory();
    await collectStats(db, af, NOW, 100);
    const r = await generateSpecials(db, af, NOW, 100);
    expect(r).toMatchObject({ day: DAY, skipped: null, errors: [] });
    const rows = (await db.query<{ market: string; line: string | null; pick: string; player_name: string | null; confidence: number; rationale: string }>(
      "select market, line::text, pick, player_name, confidence, rationale from special_selections order by market",
    )).rows;
    expect(rows.map((x) => [x.market, x.line, x.pick, x.player_name])).toEqual([["corners", "8.5", "over", null], ["scorer", null, "yes", "Bruno Striker"]]);
    expect(rows.every((x) => x.confidence >= 75)).toBe(true);
    expect(rows.map((x) => x.rationale.split(", ")[0])).toEqual(["11,0 attendus", "11 buts en 10 matchs"]);
    expect(calls.injuries).toBe(1); // only the match with a scorer candidate
    expect((await generateSpecials(db, af, NOW, 100)).skipped).toBe("already-generated");
  });

  it("drops a scorer listed as injured", async () => {
    const { af } = withHistory({ injuries: async () => [{ teamId: STRONG, playerId: STRIKER, player: "B. Striker", type: "Missing Fixture" }] });
    await collectStats(db, af, NOW, 100);
    await generateSpecials(db, af, NOW, 100);
    expect((await db.query("select 1 from special_selections where market = 'scorer'")).rows).toHaveLength(0);
  });

  it("settles from the finished match's statistics", async () => {
    const { af } = withHistory();
    await collectStats(db, af, NOW, 100);
    await generateSpecials(db, af, NOW, 100);
    const played: AfFixtureDetail = {
      fixture: { ...tomorrow[0], status: "FT", fullTime: { home: 2, away: 0 } },
      stats: [{ teamId: STRONG, corners: 6, yellow: 1, red: 0, offsides: 1, shotsOnGoal: 6, fouls: 9 }, { teamId: WEAK, corners: 2, yellow: 3, red: 0, offsides: 0, shotsOnGoal: 1, fouls: 14 }],
      players: [{ teamId: STRONG, playerId: STRIKER, name: "B. Striker", minutes: 90, substitute: false, shotsOn: 3, goals: 1 }],
    };
    const later = new Date("2026-10-27T10:00:00Z");
    await ingestAfResults(db, fakeAf({ fixtureDetails: async () => [played] }).af, later);
    expect(await settleSpecials(db, later)).toBe(2);
    const results = (await db.query<{ market: string; result: string }>("select market, result from special_selections order by market")).rows;
    expect(results).toEqual([{ market: "corners", result: "lost" }, { market: "scorer", result: "won" }]); // 8 corners < 8.5
  });
});
