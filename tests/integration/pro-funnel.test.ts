import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import type { AfStanding } from "../../scripts/lib/api-football";
import { generateCombos } from "../../scripts/lib/combos";
import { enrichSelections, isDerby } from "../../scripts/lib/enrich";
import { ingestMarkets } from "../../scripts/lib/markets-ingest";
import { ingestAfResults } from "../../scripts/lib/results";
import { loadSelections } from "../../scripts/lib/selections";
import { afFixture, fakeAf } from "./af-fixtures";
import { freshDb } from "./setup-db";

const NOW = new Date("2026-10-25T13:30:00Z");
const DAY = "2026-10-26";
const rec = (played: number, win: number, draw: number, goalsFor: number, goalsAgainst: number) => ({ played, win, draw, lose: played - win - draw, goalsFor, goalsAgainst });
const strong = (teamId: number, rank: number): AfStanding => ({
  teamId, team: `Strong ${teamId}`, rank, points: 36 - rank, tableSize: 18, form: "WWWDW",
  all: rec(14, 11, 3, 34, 9), home: rec(7, 6, 1, 20, 3), away: rec(7, 5, 2, 14, 6),
});
const weak = (teamId: number, rank: number): AfStanding => ({
  teamId, team: `Weak ${teamId}`, rank, points: 9, tableSize: 18, form: "LLDLL",
  all: rec(14, 2, 3, 9, 30), home: rec(7, 2, 2, 6, 12), away: rec(7, 0, 1, 3, 18),
});
// Three Eredivisie leaders at home against bottom sides, and one even match.
const fixtures = [
  afFixture(501, `${DAY}T12:30:00Z`, "Strong 1001", "Weak 2001", 1001, 2001, 88),
  afFixture(502, `${DAY}T14:30:00Z`, "Strong 1002", "Weak 2002", 1002, 2002, 88),
  afFixture(503, `${DAY}T16:45:00Z`, "Strong 1003", "Weak 2003", 1003, 2003, 88),
  afFixture(504, `${DAY}T19:00:00Z`, "Mid 3001", "Mid 3002", 3001, 3002, 88),
];
const table = [strong(1001, 1), strong(1002, 2), strong(1003, 3), weak(2001, 16), weak(2002, 17), weak(2003, 18),
  { ...weak(3001, 9), points: 20, form: "WDLWD" }, { ...weak(3002, 10), points: 19, form: "DLWDW" }];

let db: PGlite;
beforeEach(async () => {
  db = await freshDb();
});

const fake = () => fakeAf({ fixtureList: fixtures, standings: async () => table });

describe("API-Football-only competitions", () => {
  it("creates the matches with their teams and chart bookmaker", async () => {
    const r = await ingestMarkets(db, fake().af, NOW);
    expect(r).toMatchObject({ created: 4, fixtures: 4, requests: 2 });
    const rows = (await db.query<{ external_id: string; reference_bookmaker: string; af_season: number }>(
      "select external_id, reference_bookmaker, af_season from matches order by external_id",
    )).rows;
    expect(rows).toEqual(fixtures.map((f) => ({ external_id: `af:${f.id}`, reference_bookmaker: "af:bet365", af_season: 2026 })));
    // A second run refreshes instead of duplicating.
    await ingestMarkets(db, fake().af, NOW);
    expect((await db.query("select 1 from matches")).rows).toHaveLength(4);
    expect((await db.query("select 1 from teams")).rows).toHaveLength(8);
  });

  it("scores the legs and builds tickets from solid ones only", async () => {
    await ingestMarkets(db, fake().af, NOW);
    const { af, calls } = fake();
    const r = await generateCombos(db, NOW, undefined, af);
    expect(r.created).toBeGreaterThan(0);
    // Every match that could reach the lowest step of the big tiers is looked at closely.
    expect(r.shortlisted).toBe(4);
    expect(calls).toMatchObject({ standings: 1, range: 3, injuries: 4, h2h: 4 });
    expect(r.requests).toBe(1 + 3 + 4 * 2);
    const legs = (await db.query<{ external_id: string; rationale: string; market_key: string; tier: string }>(
      "select m.external_id, s.rationale, s.market_key, t.category as tier from ticket_selections s join matches m on m.id = s.match_id join tickets t on t.id = s.ticket_id",
    )).rows;
    // Up to ~100, solid legs only: the even match (no pick at 75) stays out.
    const strict = legs.filter((l) => Number(l.tier) <= 100);
    expect(strict.length).toBeGreaterThan(0);
    expect(strict.every((l) => l.external_id !== "af:504" && /Confiance (7[5-9]|[89]\d|100)\/100/.test(l.rationale))).toBe(true);
    expect(legs.some((l) => l.market_key === "btts")).toBe(false);
  });

  it("builds today's tickets without matches starting within 30 minutes (or started)", async () => {
    await ingestMarkets(db, fake().af, NOW);
    // 12:05 on match day: 501 kicks off at 12:30, too soon to be checked; 502 and 503 remain.
    const r = await generateCombos(db, new Date(`${DAY}T12:05:00Z`), undefined, fake().af, DAY);
    expect(r).toMatchObject({ day: DAY, skipped: null });
    const used = (await db.query<{ external_id: string }>(
      "select distinct m.external_id from ticket_selections s join matches m on m.id = s.match_id",
    )).rows.map((x) => x.external_id);
    expect(used.length).toBeGreaterThan(0);
    expect(used).not.toContain("af:501");
    expect(used).toEqual(expect.arrayContaining(["af:502", "af:503"]));
  });

  it("adds only the missing tiers on a manual run for an existing day", async () => {
    await ingestMarkets(db, fake().af, NOW);
    await db.query(
      `insert into tickets (title, category, total_odds, featured, match_day, generated_at, methodology_version)
       values ('Combiné ~2', '2', 2.01, true, $1, $2, 'old')`,
      [DAY, NOW.toISOString()],
    );
    expect((await generateCombos(db, NOW, undefined, fake().af)).skipped).toBe("already-generated");
    const r = await generateCombos(db, NOW, undefined, fake().af, DAY);
    expect(r.created).toBeGreaterThan(0);
    const old = (await db.query<{ methodology_version: string; total_odds: string }>("select methodology_version, total_odds::text from tickets where category = '2'")).rows;
    expect(old).toEqual([{ methodology_version: "old", total_odds: "2.010" }]);
  });

  it("keeps out a favourite with too many absentees", async () => {
    await ingestMarkets(db, fake().af, NOW);
    const out = Array.from({ length: 5 }, (_, i) => ({ teamId: 1001, playerId: i, player: `P${i}`, type: "Missing Fixture" }));
    const { af } = fakeAf({ fixtureList: fixtures, standings: async () => table, injuries: async (id) => (id === 501 ? out : []) });
    const r = await enrichSelections(db, af, await loadSelections(db, DAY), NOW, 100);
    const home501 = r.selections.filter((s) => s.label === "Victoire Strong 1001");
    expect(home501[0].confidence).toBeLessThan(75);
    expect(home501[0].confidenceReasons).toContain("5 absents");
  });

  it("scores nothing when the budget is spent, then reuses the day's cache", async () => {
    await ingestMarkets(db, fake().af, NOW);
    const selections = await loadSelections(db, DAY);
    const short = await enrichSelections(db, fake().af, selections, NOW, 3);
    expect(short.requests).toBe(3);
    expect(short.selections.every((s) => s.confidence === 0)).toBe(true);
    expect(short.errors.at(-1)).toMatch(/Budget/);
    const again = fake();
    const r = await enrichSelections(db, again.af, selections, NOW, 100);
    expect(again.calls).toMatchObject({ standings: 0, range: 1 }); // two UEFA calls were cached by the first run
    expect(r.selections.some((s) => (s.confidence ?? 0) >= 75)).toBe(true);
    const third = fake();
    expect((await enrichSelections(db, third.af, selections, NOW, 100)).requests).toBe(0);
  });

  it("records 90-minute scores and postponements", async () => {
    await ingestMarkets(db, fake().af, NOW);
    const done = { ...fixtures[0], status: "AET", fullTime: { home: 1, away: 1 } };
    const off = { ...fixtures[1], status: "PST" };
    const { af, calls } = fakeAf({ fixtureDetails: async (ids) => [done, off].filter((f) => ids.includes(f.id)).map((fixture) => ({ fixture, stats: [], players: [] })) });
    const r = await ingestAfResults(db, af, new Date("2026-10-27T10:00:00Z"));
    expect(r).toMatchObject({ finished: 1, postponedOrCancelled: 1, requests: 1 });
    expect(calls.ids).toBe(1);
    const rows = (await db.query<{ external_id: string; status: string; home_score: number | null }>(
      "select external_id, status, home_score from matches order by external_id",
    )).rows;
    expect(rows.slice(0, 2)).toEqual([{ external_id: "af:501", status: "finished", home_score: 1 }, { external_id: "af:502", status: "postponed", home_score: null }]);
  });
});

describe("isDerby", () => {
  it("matches provider names in either order", () => {
    expect(isDerby("Rangers", "Celtic")).toBe(true);
    expect(isDerby("Inter", "AC Milan")).toBe(true);
    expect(isDerby("Manchester United", "Liverpool")).toBe(false);
  });
});
