import { afterEach, vi } from "vitest";
import { DEFAULT_CREATIVE_STYLE, type TCreativePayload } from "@formbricks/creatives";
import { makeSurvey, makeWorkspaceState } from "@/tests/fixtures";
import { type THarness } from "@/tests/harness";
import type { TWorkspaceStateSurvey } from "@/types/config";
import { webMessages } from "@/web/tests/web-harness";

/*
 * Creatives (ENG-3994, ENG-4000, ENG-4001), moved from the old JS Core's `lib/creatives/creatives.ts`
 * and `events.ts`. SDK Core decides what the page shows and counts it; the web shell draws what it is
 * sent (`creatives.show`), makes the events request and reports presses (`creative.click`, `.dismiss`).
 * Drawing, layout and appearance are the shell's and are tested there.
 */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

export const feedbackButton = (overrides: Partial<TCreativePayload> = {}): TCreativePayload =>
  ({
    id: "creative-1",
    type: "feedbackButton",
    defaultLanguage: "en-US",
    style: DEFAULT_CREATIVE_STYLE,
    content: { label: { "en-US": "Feedback" }, icon: null },
    position: { desktop: { edge: "right", offset: 50 }, phone: null },
    destination: { type: "survey", surveyId: "survey-1", opensAs: "popup" },
    showOn: "pageView",
    triggers: [],
    conditions: null,
    displayPercentage: null,
    startAt: null,
    endAt: null,
    ...overrides,
  }) as TCreativePayload;

export const workspaceWith = (
  creatives: TCreativePayload[],
  surveys: TWorkspaceStateSurvey[] = [makeSurvey()]
) => {
  const workspace = makeWorkspaceState({ surveys });
  return { ...workspace, data: { ...workspace.data, creatives } };
};

/** The ids of the creatives the shell was last told to show. */
export const shownCreativeIds = (harness: THarness): string[] | undefined =>
  webMessages(harness, "creatives.show")
    .at(-1)
    ?.views.map(({ id }) => id);
