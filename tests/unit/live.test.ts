import { describe, expect, it } from "vitest";
import { buildBoard } from "@/lib/live";

const m = (
  id: number, league: number, status: string, date: string, homeId: number,
  goals: [number | null, number | null] = [null, null], fulltime: [number | null, number | null] = [null, null],
  elapsed: number | null = null, extra: number | null = null,
) => ({
  fixture: { id, date, status: { short: status, elapsed, extra } },
  league: { id: league },
  teams: { home: { id: homeId, name: `Home ${id}`, logo: "https://x/h.png" }, away: { id: 9000 + id, name: `Away ${id}` } },
  goals: { home: goals[0], away: goals[1] },
  score: { fulltime: { home: fulltime[0], away: fulltime[1] } },
});

describe("buildBoard", () => {
  const board = buildBoard(
    {
      errors: [],
      response: [
        m(1, 39, "FT", "2026-10-25T12:00:00+00:00", 1, [2, 1], [2, 1], 90),
        m(2, 39, "NS", "2026-10-25T16:00:00+00:00", 40), // Liverpool: popular
        m(3, 39, "2H", "2026-10-25T14:00:00+00:00", 2, [0, 0], [null, null], 90, 3),
        m(4, 135, "HT", "2026-10-25T14:00:00+00:00", 3, [1, 0], [null, null], 45),
        m(5, 2, "1H", "2026-10-25T14:00:00+00:00", 5), // not one of the 5 leagues
        m(6, 61, "PST", "2026-10-25T13:00:00+00:00", 10),
        m(7, 78, "ET", "2026-10-25T11:00:00+00:00", 11, [2, 1], [1, 1], 97), // play-off in extra time
      ],
    },
    "2026-10-25T14:31:00Z",
  );

  it("ignores other competitions and counts live + half-time", () => {
    expect(board.liveCount).toBe(3);
    expect(board.leagues.flatMap((l) => l.matches).map((x) => x.id)).not.toContain("5");
  });

  it("orders each league live, then upcoming, then finished", () => {
    expect(board.leagues.find((l) => l.code === "PL")!.matches.map((x) => x.id)).toEqual(["3", "2", "1"]);
  });

  it("keeps league order, drops empty leagues, maps postponed to off", () => {
    expect(board.leagues.map((l) => l.code)).toEqual(["PL", "SA", "BL1", "FL1"]);
    expect(board.leagues.at(-1)!.matches[0]).toMatchObject({ state: "off", status: "POSTPONED" });
  });

  it("flags popular clubs", () => {
    expect(board.popular.map((x) => x.id)).toEqual(["2"]);
  });

  it("reads the running score, then the 90-minute one once it exists, as bets settle", () => {
    const byId = new Map(board.leagues.flatMap((l) => l.matches).map((x) => [x.id, x]));
    expect([byId.get("4")!.home.score, byId.get("4")!.away.score]).toEqual([1, 0]);
    expect([byId.get("7")!.home.score, byId.get("7")!.away.score]).toEqual([1, 1]);
  });

  it("gives the minute only while the ball is in play, with stoppage time", () => {
    const minutes = Object.fromEntries(board.leagues.flatMap((l) => l.matches).map((x) => [x.id, x.minute]));
    expect(minutes).toEqual({ 1: null, 2: null, 3: "90+3", 4: null, 6: null, 7: "97" });
  });

  it("rejects an error sent with HTTP 200 and a malformed payload", () => {
    expect(() => buildBoard({ errors: { requests: "limit reached" }, response: [] }, "")).toThrow("limit reached");
    expect(() => buildBoard({ errors: [], response: [{ fixture: { id: 1 } }] }, "")).toThrow();
  });
});
