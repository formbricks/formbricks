import { describe, expect, test } from "vitest";
import {
  toDistributionStats,
  toDistributionTimeSeries,
  toNetworkStats,
  toResponseShares,
} from "./stats-math";

describe("toDistributionStats", () => {
  test("the completion rate is completed responses over opens, as a percentage with two decimals", () => {
    expect(toDistributionStats({ opens: 3, responses: 2, completedResponses: 1, invites: 0 })).toEqual({
      opens: 3,
      responses: 2,
      completedResponses: 1,
      completionRate: 33.33,
      invites: 0,
    });
  });

  test("with no opens the rate is 0, not a division by zero", () => {
    expect(
      toDistributionStats({ opens: 0, responses: 2, completedResponses: 2, invites: 0 }).completionRate
    ).toBe(0);
  });

  test("responses without a display can take the rate past 100", () => {
    expect(
      toDistributionStats({ opens: 2, responses: 5, completedResponses: 5, invites: 0 }).completionRate
    ).toBe(250);
  });
});

describe("toDistributionTimeSeries", () => {
  test("lists every UTC day of the range, a day with nothing counted as zeros with no rate", () => {
    const series = toDistributionTimeSeries({
      range: { from: "2026-12-01", to: "2026-12-03" },
      opens: [{ day: "2026-12-01", count: 4 }],
      responses: [{ day: "2026-12-01", responses: 3, completedResponses: 2 }],
    });

    expect(series.days).toEqual([
      { date: "2026-12-01", opens: 4, responses: 3, completedResponses: 2, completionRate: 50 },
      { date: "2026-12-02", opens: 0, responses: 0, completedResponses: 0, completionRate: null },
      { date: "2026-12-03", opens: 0, responses: 0, completedResponses: 0, completionRate: null },
    ]);
  });

  test("totals the range for the stat cards", () => {
    const series = toDistributionTimeSeries({
      range: { from: "2026-12-01", to: "2026-12-02" },
      opens: [
        { day: "2026-12-01", count: 4 },
        { day: "2026-12-02", count: 4 },
      ],
      responses: [
        { day: "2026-12-01", responses: 3, completedResponses: 2 },
        { day: "2026-12-02", responses: 1, completedResponses: 1 },
      ],
    });

    expect(series.totals).toEqual({ opens: 8, responses: 4, completedResponses: 3, completionRate: 37.5 });
  });

  test("an empty range has zero totals and no rate", () => {
    const series = toDistributionTimeSeries({
      range: { from: "2026-12-01", to: "2026-12-01" },
      opens: [],
      responses: [],
    });

    expect(series.totals).toEqual({ opens: 0, responses: 0, completedResponses: 0, completionRate: null });
    expect(series.days).toHaveLength(1);
  });

  test("opens without responses give a rate of 0, not an empty one", () => {
    const series = toDistributionTimeSeries({
      range: { from: "2026-12-01", to: "2026-12-01" },
      opens: [{ day: "2026-12-01", count: 5 }],
      responses: [],
    });

    expect(series.totals.completionRate).toBe(0);
    expect(series.days[0].completionRate).toBe(0);
  });

  test("ignores counts outside the range", () => {
    const series = toDistributionTimeSeries({
      range: { from: "2026-12-02", to: "2026-12-02" },
      opens: [{ day: "2026-12-01", count: 5 }],
      responses: [{ day: "2026-12-03", responses: 1, completedResponses: 1 }],
    });

    expect(series.totals).toEqual({ opens: 0, responses: 0, completedResponses: 0, completionRate: null });
  });
});

describe("toResponseShares", () => {
  test("gives each distribution its share of the survey's responses, to one decimal", () => {
    expect(
      toResponseShares(
        new Map([
          ["a", 3],
          ["b", 1],
        ])
      )
    ).toEqual(
      new Map([
        ["a", 75],
        ["b", 25],
      ])
    );
  });

  test("rounds so the shares add up to exactly 100%", () => {
    const shares = toResponseShares(
      new Map([
        ["a", 1],
        ["b", 1],
        ["c", 1],
      ])
    );

    expect([...shares.values()]).toEqual([33.4, 33.3, 33.3]);
    expect([...shares.values()].reduce((sum, share) => sum + share * 10, 0)).toBe(1000);
  });

  test("gives the larger remainders the rounding left over", () => {
    expect(
      toResponseShares(
        new Map([
          ["a", 1],
          ["b", 2],
          ["c", 3],
        ])
      )
    ).toEqual(
      new Map([
        ["a", 16.7],
        ["b", 33.3],
        ["c", 50],
      ])
    );
  });

  test("a survey without responses gives every distribution 0", () => {
    expect(
      toResponseShares(
        new Map([
          ["a", 0],
          ["b", 0],
        ])
      )
    ).toEqual(
      new Map([
        ["a", 0],
        ["b", 0],
      ])
    );
  });
});

describe("toNetworkStats", () => {
  test("splits opens and responses by network, every network listed, untagged last", () => {
    const rows = toNetworkStats({
      opens: [
        { source: "linkedin", count: 3 },
        { source: "x", count: 1 },
        { source: null, count: 6 },
      ],
      responses: [
        { source: "linkedin", count: 3 },
        { source: "x", count: 1 },
        { source: null, count: 2 },
      ],
    });

    expect(rows).toEqual([
      { network: "linkedin", opens: 3, responses: 3 },
      { network: "threads", opens: 0, responses: 0 },
      { network: "facebook", opens: 0, responses: 0 },
      { network: "reddit", opens: 0, responses: 0 },
      { network: "x", opens: 1, responses: 1 },
      { network: null, opens: 6, responses: 2 },
    ]);
  });

  test("counts a source that is not one of the post's networks as untagged", () => {
    const rows = toNetworkStats({
      opens: [
        { source: "newsletter", count: 1 },
        { source: null, count: 1 },
      ],
      responses: [{ source: "newsletter", count: 1 }],
    });

    expect(rows.at(-1)).toEqual({ network: null, opens: 2, responses: 1 });
  });
});
