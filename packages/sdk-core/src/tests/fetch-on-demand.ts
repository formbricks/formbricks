import { expect } from "vitest";
import type { TStartMessage } from "@/bridge/types";
import { APP_URL, WORKSPACE_ID, makeSurvey } from "@/tests/fixtures";
import { type THarness, createHarness } from "@/tests/harness";
import type { TWorkspaceStateSettings, TWorkspaceStateSurvey } from "@/types/config";

// Shared by the fetch-on-demand tests (ENG-7905, ADR 0096) in `lib/survey/tests`.

export const SETUP = { workspaceId: WORKSPACE_ID, appUrl: APP_URL };

/** A survey with content only the survey endpoint carries. */
export const fullSurvey = (overrides: Partial<TWorkspaceStateSurvey> = {}): TWorkspaceStateSurvey =>
  makeSurvey({
    welcomeCard: { enabled: true, headline: { default: "Hi" } },
    questions: [{ id: "q1", type: "openText", headline: { default: "Why?" } }],
    endings: [{ id: "end", type: "endScreen" }],
    styling: { overwriteThemeStyling: true, brandColor: { light: "#123456" } },
    customCss: { light: "@layer fb-survey { #fbjs { color: red } }" },
    ...overrides,
  });

export const setUp = async (
  surveys: TWorkspaceStateSurvey[],
  { start = {}, settings }: { start?: Partial<TStartMessage>; settings?: TWorkspaceStateSettings } = {}
): Promise<THarness> => {
  const harness = await createHarness();
  harness.serveTargeting({ surveys, ...(settings && { settings }) });
  harness.start(start);
  expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });
  return harness;
};

export const track = (harness: THarness) => harness.run("track", { code: "checkout" });

export const shownSurvey = (harness: THarness): Record<string, unknown> =>
  harness.messages("survey.show").at(-1)?.props.survey as Record<string, unknown>;
