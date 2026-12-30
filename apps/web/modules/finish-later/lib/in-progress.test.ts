import { describe, expect, test } from "vitest";
import { isResponseInProgress } from "./in-progress";

const LAST_ANSWER = new Date("2026-12-01T10:00:00.000Z");

const inProgress = (overrides: Partial<Parameters<typeof isResponseInProgress>[0]> = {}) =>
  isResponseInProgress({
    response: { finished: false, lastAnsweredAt: LAST_ANSWER },
    finishLater: { enabled: true, duration: "1w" },
    isOpen: true,
    now: new Date("2026-12-02T10:00:00.000Z"),
    ...overrides,
  });

describe("isResponseInProgress", () => {
  test("an unfinished response with time left on an open link is", () => {
    expect(inProgress()).toBe(true);
  });

  test.each([
    ["finished", { response: { finished: true, lastAnsweredAt: LAST_ANSWER } }],
    ["from before the feature, without a time", { response: { finished: false, lastAnsweredAt: null } }],
    ["on a closed survey or paused link", { isOpen: false }],
    ["with the setting off", { finishLater: { enabled: false, duration: "1w" } as const }],
    ["on a distribution without the setting", { finishLater: null }],
  ])("a response %s isn't", (_name, overrides) => {
    expect(inProgress(overrides)).toBe(false);
  });

  test.each([
    ["browserClose", "2026-12-02T10:00:00.000Z"],
    ["24h", "2026-12-02T10:00:00.000Z"],
    ["1w", "2026-12-08T10:00:00.000Z"],
    ["1m", "2026-12-31T10:00:00.000Z"],
  ] as const)("%s ends at %s, to the millisecond", (duration, end) => {
    const finishLater = { enabled: true, duration };

    expect(inProgress({ finishLater, now: new Date(new Date(end).getTime() - 1) })).toBe(true);
    expect(inProgress({ finishLater, now: new Date(end) })).toBe(false);
  });
});
