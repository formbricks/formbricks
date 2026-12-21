import { describe, expect, test } from "vitest";
import { toDistributionStats } from "./stats-math";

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
