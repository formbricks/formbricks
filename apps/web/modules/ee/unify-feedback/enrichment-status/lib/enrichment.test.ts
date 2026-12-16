import { describe, expect, test } from "vitest";
import {
  ENRICHMENT_POLL_INTERVAL_MS,
  ENRICHMENT_STALL_POLLS,
  ENRICHMENT_STALL_WINDOW_MS,
  getEnrichmentIndicatorState,
  totalFailedTerminalEnrichments,
  totalPendingEnrichments,
} from "./enrichment";
import type { TEnrichmentProgress } from "./enrichment";

const progress = (overrides: Partial<TEnrichmentProgress>): TEnrichmentProgress => ({
  kind: "sentiment",
  eligible: 0,
  done: 0,
  failedTerminal: 0,
  pending: 0,
  ...overrides,
});

describe("totalPendingEnrichments", () => {
  test("sums pending across enrichments", () => {
    expect(
      totalPendingEnrichments([progress({ pending: 5 }), progress({ kind: "emotions", pending: 3 })])
    ).toBe(8);
  });

  test("is zero for an empty list", () => {
    expect(totalPendingEnrichments([])).toBe(0);
  });
});

describe("totalFailedTerminalEnrichments", () => {
  test("sums failedTerminal across enrichments", () => {
    expect(
      totalFailedTerminalEnrichments([
        progress({ failedTerminal: 20 }),
        progress({ kind: "emotions", failedTerminal: 5 }),
      ])
    ).toBe(25);
  });

  test("is zero when nothing has failed permanently", () => {
    expect(totalFailedTerminalEnrichments([progress({ pending: 40 })])).toBe(0);
  });
});

describe("ENRICHMENT_STALL_POLLS", () => {
  test("covers a two-minute stall window at the poll interval", () => {
    expect(ENRICHMENT_STALL_WINDOW_MS).toBe(120_000);
    expect(ENRICHMENT_STALL_POLLS * ENRICHMENT_POLL_INTERVAL_MS).toBe(ENRICHMENT_STALL_WINDOW_MS);
    expect(ENRICHMENT_STALL_POLLS).toBe(24);
  });
});

describe("getEnrichmentIndicatorState", () => {
  test("shows progress while work is pending and the poll is running", () => {
    expect(getEnrichmentIndicatorState([progress({ pending: 120 })], false)).toBe("in-progress");
  });

  // ENG-8009: once the pending total stops moving the poll stops, so a spinner would promise progress
  // that nothing is checking for.
  test("offers a Refresh instead of the spinner once pending work has stalled", () => {
    expect(getEnrichmentIndicatorState([progress({ pending: 120 })], true)).toBe("stalled");
  });

  test("reports permanent failures, never stalled, once nothing is pending", () => {
    expect(getEnrichmentIndicatorState([progress({ failedTerminal: 20 })], true)).toBe("failed");
  });

  test("hides with nothing pending and nothing failed", () => {
    expect(getEnrichmentIndicatorState([progress({ done: 5, eligible: 5 })], true)).toBe("hidden");
  });
});
