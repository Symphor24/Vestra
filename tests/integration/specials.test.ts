import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import type { AfFixture, AfFixtureDetail } from "../../scripts/lib/api-football";
import { collectStats } from "../../scripts/lib/fixture-stats";
import { ingestMarkets } from "../../scripts/lib/markets-ingest";
import { ingestAfResults } from "../../scripts/lib/results";
import { generatePoker } from "../../scripts/lib/poker";
import { settleTickets } from "../../scripts/lib/settle-tickets";
import { generateSpecials, settleSpecials } from "../../scripts/lib/specials";
import type { PokerSelection } from "../../src/lib/combos/tiers";
import { parseSpecials, parseTickets } from "../../src/lib/supabase/parse";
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

  it("does nothing before 13:00 UTC once today has its selections, and catches today up otherwise", async () => {
    const { af } = withHistory();
    await collectStats(db, af, NOW, 100);
    const morning = new Date(`${DAY}T07:15:00Z`);
    const r = await generateSpecials(db, af, morning, 100);
    expect(r).toMatchObject({ day: DAY, skipped: null });
    expect(r.created).toBeGreaterThanOrEqual(1);
    expect(await generateSpecials(db, af, morning, 100)).toMatchObject({ day: "2026-10-27", skipped: "before-13h", requests: 0 });
  });

  it("catches up an explicit day whatever the hour, matches about to start left out", async () => {
    const { af } = withHistory();
    await collectStats(db, af, NOW, 100);
    // 13:00 on the day: 501 (12:30) has started, only 504 (19:00, no history) is left.
    expect(await generateSpecials(db, af, new Date(`${DAY}T13:00:00Z`), 100, [], DAY)).toMatchObject({ day: DAY, created: 0, skipped: null });
    const r = await generateSpecials(db, af, new Date(`${DAY}T11:00:00Z`), 100, [], DAY);
    expect(r).toMatchObject({ day: DAY, skipped: null });
    expect(r.created).toBeGreaterThanOrEqual(1);
  });

  it("builds special tickets from the published selections, each leg linked to its row", async () => {
    // Same history for 504's teams (3001 like 1001, 3002 like 2001), and a shorter corners price there: 1.60 × 1.40 ≈ ~2.
    const swap = (id: number) => (id === STRONG ? 3001 : id === WEAK ? 3002 : id + 5000);
    const more: AfFixtureDetail[] = past.map((d) => ({
      fixture: { ...d.fixture, id: d.fixture.id + 1000, homeId: swap(d.fixture.homeId), awayId: swap(d.fixture.awayId) },
      stats: d.stats.map((x) => ({ ...x, teamId: swap(x.teamId) })), players: [],
    }));
    const shorter = [{ id: 45, values: [["Over 8.5", "1.40"], ["Under 8.5", "2.90"]].map(([value, odd]) => ({ value, odd })) }];
    const { af } = fakeAf({
      fixtureList: tomorrow,
      odds: (id) => (id === 504 ? afOdds(id, [book("Bet365", [...Object.values(BETS), ...shorter])]) : odds(id)),
      finishedFixtures: async () => [...past, ...more].map((d) => d.fixture),
      fixtureDetails: async (ids) => [...past, ...more].filter((d) => ids.includes(d.fixture.id)),
    });
    await collectStats(db, af, NOW, 100);
    const r = await generateSpecials(db, af, NOW, 100);
    expect(r.tickets).toBeGreaterThanOrEqual(1);
    const [ticket] = parseTickets((await db.query<{ j: unknown }>("select public.ui_tickets($1) as j", [NOW.toISOString()])).rows[0].j);
    expect(ticket).toMatchObject({ kind: "special", tier: 2, featured: false });
    expect((await db.query("select 1 from ticket_selections where special_selection_id is null")).rows).toHaveLength(0);
    // Settled by the statistics, like the selections themselves.
    await db.query("update special_selections set result = 'won'");
    await db.query("update matches set status = 'finished', home_score = 1, away_score = 0");
    await settleTickets(db, NOW);
    expect((await db.query("select result from tickets")).rows).toEqual([{ result: "won" }]);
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

describe("poker tickets", () => {
  // Five more matches tomorrow: poker legs are 4.00 at most, so a ~1 000 ticket needs five of them.
  const EXTRA = [601, 602, 603, 604, 605];
  beforeEach(async () => {
    const list = EXTRA.map((id, i) => afFixture(id, `${DAY}T15:00:00Z`, `Home ${i}`, `Away ${i}`, 4000 + 2 * i, 4001 + 2 * i, 88));
    await ingestMarkets(db, fakeAf({ fixtureList: list, odds }).af, NOW);
  });
  const others = () => Promise.all([504, ...EXTRA].map(matchOf));
  const matchOf = async (fixture: number) =>
    (await db.query<{ id: string; h: string; a: string }>("select id::text as id, home_team_id::text as h, away_team_id::text as a from matches where api_football_id = $1", [fixture])).rows[0];
  const leg = (m: { id: string; h: string; a: string }, extra: Partial<PokerSelection>): PokerSelection => ({
    matchId: m.id, teamIds: [m.h, m.a], kickoffAt: `${DAY}T12:30:00Z`, market: "totals_3.5", pick: "over", odds: 4, probability: 0.95 / 4, confidence: 80,
    observedAt: NOW.toISOString(), dropped: false, label: "leg", matchLabel: "match", ...extra,
  });
  const corners = (line: number, odds: number): Partial<PokerSelection> => ({
    market: "corners", pick: "over", odds, label: `Plus de ${line} corners`, confidence: 80,
    special: { market: "corners", line, pick: "over", player: null, bookmaker: "af:bet365", confidence: 80, reasons: ["11,0 attendus"] },
  });

  it("stores a special leg unpublished, shows its label, and settles it from its special selection", async () => {
    const a = await matchOf(501);
    // 3.90 × 4⁴ ≈ 998: the ~1 000 tier, the special leg (best chance per price) and four classic ones.
    // A long shot is never used, however well its history backs it.
    const pool = [leg(a, corners(9.5, 3.9)), ...(await others()).map((m) => leg(m, {})), leg(a, { ...corners(13.5, 30), probability: 0.9 })];
    const r = await generatePoker(db, DAY, NOW, pool);
    expect(r).toMatchObject({ created: 1, skipped: null });
    expect((await generatePoker(db, DAY, NOW, pool)).skipped).toBe("already-generated");

    const sp = (await db.query<{ id: string; published: boolean }>("select id::text as id, published from special_selections")).rows;
    expect(sp).toEqual([{ id: expect.any(String), published: false }]);
    const legs = (await db.query<{ market_key: string; special: string | null }>(
      "select market_key, special_selection_id::text as special from ticket_selections order by position")).rows;
    expect(legs).toHaveLength(5);
    expect(legs.filter((l) => l.special)).toEqual([{ market_key: "corners", special: sp[0].id }]);

    // Hidden from the specials page, labelled on the ticket.
    expect(parseSpecials((await db.query<{ j: unknown }>("select public.ui_specials($1) as j", [NOW.toISOString()])).rows[0].j)).toEqual([]);
    const [ticket] = parseTickets((await db.query<{ j: unknown }>("select public.ui_tickets($1) as j", [NOW.toISOString()])).rows[0].j);
    expect(ticket).toMatchObject({ tier: 1000 });
    expect(ticket.legs.find((l) => l.market === "corners")!.label).toBe("Plus de 9,5 corners");

    // The special leg waits for its statistics; the classic ones settle from the score.
    await db.query("update matches set status = 'finished', home_score = 3, away_score = 2");
    expect(await settleTickets(db, NOW)).toEqual({ legs: 4, tickets: 0 });
    await db.query("update special_selections set result = 'won'");
    expect(await settleTickets(db, NOW)).toEqual({ legs: 1, tickets: 1 });
    expect((await db.query("select result from tickets")).rows).toEqual([{ result: "won" }]);
  });

  it("reuses a line the specials page already shows", async () => {
    const { af } = withHistory();
    await collectStats(db, af, NOW, 100);
    const pool: PokerSelection[] = [];
    await generateSpecials(db, af, NOW, 100, pool);
    // Confirmed by the history: over 8.5 (published too), under 11.5, the striker; over 11.5 is not (11 expected).
    expect(pool.map((l) => l.label).sort()).toEqual(["Buteur : Bruno Striker", "Moins de 11,5 corners", "Plus de 8,5 corners"]);
    const over = pool.find((l) => l.label === "Plus de 8,5 corners")!;
    // 1.60 × 3.60⁵ ≈ 967, impossible without the corners leg; which a score under 75 keeps out.
    const fives = (await others()).slice(0, 5).map((m) => leg(m, { odds: 3.6, probability: 0.95 / 3.6 }));
    expect((await generatePoker(db, DAY, NOW, [{ ...over, confidence: 74 }, ...fives])).created).toBe(0);
    expect((await generatePoker(db, DAY, NOW, [over, ...(await others()).slice(0, 5).map((m) => leg(m, { odds: 3.6, probability: 0.95 / 3.6 }))])).created).toBe(1);
    const rows = (await db.query<{ published: boolean; linked: number }>(
      `select sp.published, (select count(*)::int from ticket_selections s where s.special_selection_id = sp.id) as linked
       from special_selections sp where sp.market = 'corners'`)).rows;
    expect(rows).toEqual([{ published: true, linked: 1 }]);
  });
});
