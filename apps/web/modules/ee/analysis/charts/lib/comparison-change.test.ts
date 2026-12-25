import { describe, expect, test } from "vitest";
import { formatPeriod, getComparisonChange } from "./comparison-change";

const change = (measure: string, current: number, earlier: number) =>
  getComparisonChange(`FeedbackRecords.${measure}`, current, earlier, "en-US");

describe("getComparisonChange", () => {
  test.each([
    ["npsScore", 25, 15, "up", "good", "+10"],
    ["npsScore", 25, 35, "down", "bad", "−10"],
    ["csatScore", 50, 60, "down", "bad", "−10"],
    ["npsPromoterPercent", 50, 45, "up", "good", "+5"],
    ["npsDetractorPercent", 25, 30, "down", "good", "−5"],
    ["csatDissatisfiedPercent", 30, 20, "up", "bad", "+10"],
    ["npsPassivePercent", 20, 30, "down", "neutral", "−10"],
    ["csatNeutralPercent", 30, 20, "up", "neutral", "+10"],
  ])("%s from %d now to %d before", (measure, current, earlier, direction, tone, amount) => {
    expect(change(measure, current, earlier)).toEqual({ direction, tone, amount, isPoints: true });
  });

  test("leaves CES and plain counts neutral and out of points", () => {
    expect(change("cesAverage", 5.2, 4.9)).toEqual({
      direction: "up",
      tone: "neutral",
      amount: "+0.3",
      isPoints: false,
    });
    expect(change("count", 1200, 200)).toMatchObject({ tone: "neutral", amount: "+1,000", isPoints: false });
  });

  test("reads a change that rounds away as no change", () => {
    expect(change("npsScore", 11.4, 11.3)).toEqual({
      direction: "none",
      tone: "neutral",
      amount: "±0",
      isPoints: true,
    });
  });
});

describe("formatPeriod", () => {
  const plain = (text: string) => text.replaceAll(/\s/g, " ");

  test("prints calendar days as the days they name", () => {
    expect(plain(formatPeriod({ from: "2026-11-01", to: "2026-11-25" }, "en-US", "UTC"))).toBe(
      "Nov 1 – 25, 2026"
    );
    expect(plain(formatPeriod({ from: "2026-12-24", to: "2026-12-24" }, "en-US", "UTC"))).toBe(
      "Dec 24, 2026"
    );
  });

  test("prints instants with their time in the given zone", () => {
    const period = { from: "2026-12-23T12:00:00.000Z", to: "2026-12-24T11:59:59.999Z" };
    expect(plain(formatPeriod(period, "en-US", "UTC"))).toBe(
      "Dec 23, 2026, 12:00 PM – Dec 24, 2026, 11:59 AM"
    );
  });
});

test("takes the change between the values as printed, so 50 and 50 is no change", () => {
  expect(getComparisonChange("FeedbackRecords.npsScore", 50.4, 49.6, "en-US")).toMatchObject({
    direction: "none",
    amount: "±0",
  });
});
