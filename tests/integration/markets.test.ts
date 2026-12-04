import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { AfApiError, apiFootball } from "../../scripts/lib/api-football";
import { HttpError } from "../../scripts/lib/http";
import { withSyncRun } from "../../scripts/lib/main";
import { ingestMarkets, marketRows, pickMarketsBookmaker } from "../../scripts/lib/markets-ingest";
import { afFixtures, afOdds, BETS, book, fakeAf } from "./af-fixtures";
import { seedTwoSyncs } from "./fixtures";
import { freshDb } from "./setup-db";

const MORNING = new Date("2026-10-25T07:30:00Z");
const AFTERNOON = new Date("2026-10-25T13:30:00Z");
let db: PGlite;

beforeEach(async () => {
  db = await freshDb();
  await seedTwoSyncs(db);
});

const count = async (sql: string) => Number((await db.query<{ n: string }>(sql)).rows[0].n);

describe("ingestMarkets", () => {
  it("links fixtures and stores every complete market", async () => {
    const { af } = fakeAf();
    const r = await ingestMarkets(db, af, MORNING);
    expect(r.linked).toBe(5);
    expect(await count("select count(*) n from matches where api_football_id is not null")).toBe(5);
    const keys = (await db.query<{ market_key: string }>("select distinct market_key from odds_snapshots where bookmaker = 'af:bet365' order by 1")).rows;
    expect(keys.map((k) => k.market_key)).toEqual(["btts", "double_chance", "h2h", "totals_1.5", "totals_2.5", "totals_3.5"]);
    expect(r.snapshots).toBe(5 * 14);
  });

  it("drops an incomplete market but keeps the others", async () => {
    const noUnder = { ...BETS[5], values: BETS[5].values.filter((v) => v.value !== "Under 2.5") };
    const { af } = fakeAf({ odds: (id) => afOdds(id, [book("Bet365", [BETS[1], BETS[12], noUnder, BETS[8]])]) });
    await ingestMarkets(db, af, MORNING);
    expect(await count("select count(*) n from odds_snapshots where market_key = 'totals_2.5'")).toBe(0);
    expect(await count("select count(distinct market_key) n from odds_snapshots where bookmaker = 'af:bet365'")).toBe(5);
  });

  it("skips and reports an ambiguous fixture", async () => {
    const dup = { ...afFixtures()[0], id: 999, home: "Home X", away: "Away X" };
    const { af } = fakeAf({ fixtureList: [...afFixtures(), dup] });
    const r = await ingestMarkets(db, af, MORNING);
    expect(r.linked).toBe(4);
    expect(r.unmatched).toEqual(["Home 1 – Away 1"]);
    expect(await count("select count(*) n from matches where api_football_id is not null")).toBe(4);
  });

  it("stops at the daily budget and records requests used", async () => {
    const { af } = fakeAf();
    const r = await withSyncRun(db, "ingest-markets", async () => {
      const result = await ingestMarkets(db, af, MORNING, 2);
      return { items: result.snapshots, result, credits: result.requests };
    });
    expect(r.requests).toBe(2); // fixtures + one odds call for the league
    const runs = (await db.query<{ credits_used: number }>("select credits_used from sync_runs where job = 'ingest-markets'")).rows;
    expect(runs).toEqual([{ credits_used: 2 }]);
    // The next run of the day only has what is left.
    expect((await ingestMarkets(db, af, AFTERNOON, 2)).requests).toBe(0);
  });

  it("records requests used even when the run has errors", async () => {
    const { af, calls } = fakeAf({ odds: (id) => { if (id === 102) throw new Error("boom"); return afOdds(id); } });
    await expect(
      withSyncRun(db, "ingest-markets", async () => {
        const result = await ingestMarkets(db, af, MORNING);
        return { items: result.snapshots, result, credits: result.requests, error: result.errors.join("\n") || undefined };
      }),
    ).rejects.toThrow("boom");
    const [run] = (await db.query<{ status: string; credits_used: number }>("select status, credits_used from sync_runs where job = 'ingest-markets'")).rows;
    expect(run).toEqual({ status: "error", credits_used: 2 });
    expect(calls.odds).toBe(1);
    expect((await ingestMarkets(db, fakeAf().af, AFTERNOON, 2)).requests).toBe(0);
  });

  it("stops the odds loop on an API-level error", async () => {
    const { af, calls } = fakeAf({ odds: () => { throw new AfApiError(200, "API-Football : plan"); } });
    const r = await ingestMarkets(db, af, MORNING);
    expect(calls.odds).toBe(1);
    expect(r.requests).toBe(2);
    expect(r.errors).toHaveLength(1);
  });

  it("stops the odds loop on a real HTTP 429", async () => {
    const { af, calls } = fakeAf({ odds: () => { throw new HttpError(429, "HTTP 429 sur /odds"); } });
    const r = await ingestMarkets(db, af, MORNING);
    expect(calls.odds).toBe(1);
    expect(r.errors).toHaveLength(1);
  });

  it("keeps the bookmaker chosen on the first pass", async () => {
    await ingestMarkets(db, fakeAf({ odds: (id) => afOdds(id, [book("SmallBook", [BETS[1]])]) }).af, MORNING);
    await ingestMarkets(db, fakeAf({ odds: (id) => afOdds(id, [book("SmallBook", [BETS[1]]), book("Bet365")]) }).af, AFTERNOON);
    const rows = (await db.query<{ markets_bookmaker: string }>("select distinct markets_bookmaker from matches where api_football_id is not null")).rows;
    expect(rows).toEqual([{ markets_bookmaker: "af:smallbook" }]);
    expect(await count("select count(*) n from odds_snapshots where bookmaker = 'af:bet365'")).toBe(0);
  });

  it("still fetches when GitHub starts the run hours late", async () => {
    const { af, calls } = fakeAf();
    const r = await ingestMarkets(db, af, new Date("2026-10-25T18:20:00Z"));
    expect(r.linked).toBe(5);
    expect(calls.odds).toBe(1);
  });
});

describe("marketRows / pickMarketsBookmaker", () => {
  it("prefers bet365 when it has the four bets, else the fullest book", () => {
    const o = afOdds(1, [book("Zeta", [BETS[1], BETS[8]]), book("Alpha", [BETS[1], BETS[8]]), book("Bet365")]);
    expect(pickMarketsBookmaker(o)).toBe("af:bet365");
    expect(pickMarketsBookmaker(afOdds(1, [book("Zeta", [BETS[1], BETS[8]]), book("Alpha", [BETS[1], BETS[8]])]))).toBe("af:alpha");
  });

  it("maps the picks to our keys", () => {
    const rows = marketRows(afOdds(1), "af:bet365");
    expect(rows).toContainEqual({ market: "double_chance", pick: "X2", odds: 2.75 });
    expect(rows).toContainEqual({ market: "totals_3.5", pick: "under", odds: 1.4 });
    expect(rows.some((r) => r.market === ("totals_0.5" as never))).toBe(false);
  });
});

describe("apiFootball", () => {
  const reply = (body: unknown) => (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;

  it("turns a rateLimit error in a 200 response into HTTP 429", async () => {
    const af = apiFootball("k".repeat(12), reply({ errors: { rateLimit: "Too many requests" }, response: [] }), 0, 0);
    await expect(af.fixtures("2026-10-26")).rejects.toMatchObject({ status: 429 });
  });

  it("makes a single HTTP attempt per call", async () => {
    let n = 0;
    const f = (async () => (n++, new Response("", { status: 500 }))) as unknown as typeof fetch;
    await expect(apiFootball("k".repeat(12), f, 0).fixtures("2026-10-26")).rejects.toMatchObject({ status: 500 });
    expect(n).toBe(1);
  });

  it("parses fixtures and league odds", async () => {
    const fx = {
      fixture: { id: 7, date: "2026-10-26T19:45:00+00:00", status: { short: "FT" } },
      league: { id: 39, season: 2026 },
      teams: { home: { id: 1, name: "A", logo: "a.png" }, away: { id: 2, name: "B" } },
      score: { fulltime: { home: 2, away: 1 } },
    };
    expect(await apiFootball("k".repeat(12), reply({ errors: [], response: [fx] }), 0).fixtures("2026-10-26")).toEqual([
      { id: 7, date: "2026-10-26T19:45:00+00:00", leagueId: 39, season: 2026, home: "A", away: "B", homeId: 1, awayId: 2,
        homeLogo: "a.png", awayLogo: null, status: "FT", fullTime: { home: 2, away: 1 } },
    ]);
    const empty = await apiFootball("k".repeat(12), reply({ errors: [], response: [], paging: { current: 1, total: 3 } }), 0).leagueOdds(39, 2026, "2026-10-26", 1);
    expect(empty).toEqual({ items: [], totalPages: 3 });
  });

  it("accepts numeric values in bets we do not use", async () => {
    // Seen in production: e.g. exact-goals bets send `value: 1`.
    const odds = { fixture: { id: 7 }, update: "2026-10-28T13:00:00+00:00", bookmakers: [{ name: "Bet365", bets: [
      { id: 38, values: [{ value: 1, odd: 3.4 }] },
      { id: 8, values: [{ value: "Yes", odd: "1.57" }, { value: "No", odd: "2.25" }] },
    ] }] };
    const got = await apiFootball("k".repeat(12), reply({ errors: [], response: [odds] }), 0).leagueOdds(39, 2026, "2026-10-28", 1);
    expect(got.items[0].bookmakers[0].bets[0].values[0]).toEqual({ value: "1", odd: "3.4" });
  });

  it("retries a rate-limited call once after a pause", async () => {
    let n = 0;
    const f = (async () => new Response(JSON.stringify(n++ ? { errors: [], response: [] } : { errors: { rateLimit: "Too many" }, response: [] }))) as unknown as typeof fetch;
    expect(await apiFootball("k".repeat(12), f, 0, 0).injuries(7)).toEqual([]);
    expect(n).toBe(2);
  });

  it("flattens grouped standings", async () => {
    const rec = { played: 10, win: 6, draw: 2, lose: 2, goals: { for: 20, against: 9 } };
    const row = (id: number, rank: number) => ({ rank, points: 30 - rank, form: "WWDLW", team: { id, name: `T${id}` }, all: rec, home: rec, away: rec });
    const body = { errors: [], response: [{ league: { standings: [[row(1, 1), row(2, 2)], [row(3, 1)]] } }] };
    const got = await apiFootball("k".repeat(12), reply(body), 0).standings(2, 2026);
    expect(got.map((s) => [s.teamId, s.rank, s.tableSize])).toEqual([[1, 1, 2], [2, 2, 2], [3, 1, 1]]);
    expect(got[0].home).toEqual({ played: 10, win: 6, draw: 2, lose: 2, goalsFor: 20, goalsAgainst: 9 });
  });
});
