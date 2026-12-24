import { afterEach, vi } from "vitest";
import type { TStartMessage } from "@/bridge/types";
import { makeWorkspaceState } from "@/tests/fixtures";
import { type THarness, createSetUpHarness } from "@/tests/harness";
import type { TWorkspaceStateSurvey } from "@/types/config";

/*
 * Moved from packages/js-core/src/lib/survey/tests/widget.test.ts and survey-concurrency.test.ts, and
 * driven through the bridge: `survey.show` stands in for `renderSurvey`, and the shell's `survey.*`
 * messages for the renderer's callbacks. Assertions that changed for the bridge name ENG-7623.
 *
 * Not moved: the renderer script loading, prefetch, nonce, live region and widget container (the web
 * shell, ENG-7732), show conditions, a creative's click and SPA navigation (web build, ENG-7734), and the
 * renderer's own language resolver (SDK Core imports the shared matcher itself, ENG-7620 #16).
 */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

export const setUp = (surveys: TWorkspaceStateSurvey[], options: { start?: Partial<TStartMessage> } = {}) =>
  createSetUpHarness({ workspace: makeWorkspaceState({ surveys }), ...options });

/** A segment with no filters: anonymous visitors see its surveys too. */
export const SEGMENT = { id: "segment-1", hasFilters: false };

export const track = (harness: THarness, properties?: unknown) =>
  harness.run("track", { code: "checkout", ...(properties ? { properties } : {}) });
