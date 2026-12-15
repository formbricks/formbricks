import { afterEach, describe, expect, test, vi } from "vitest";
import { makeSurvey, makeWorkspaceState } from "@/tests/fixtures";
import { createSetUpHarness } from "@/tests/harness";

/*
 * ENG-7620's language rules, driven through the bridge: a survey in a missing language (#14) and the
 * language matcher (#16). The other rules are in `one-behavior.test.ts`.
 */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ENG-7620 #14 (shared bug: a survey in a missing language never shows): it's a rule", () => {
  test("the survey is skipped and SDK Core logs why", async () => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({
        surveys: [
          makeSurvey({
            languages: [
              { language: { code: "en" }, default: true, enabled: true },
              { language: { code: "de" }, default: false, enabled: true },
            ],
          }),
        ],
      }),
    });
    await harness.run("setLanguage", { language: "fr" });

    await harness.run("track", { code: "checkout" });

    expect(harness.shownSurveyIds()).toEqual([]);
    expect(harness.logs("debug")).toContain('Survey "survey-1" is not available in specified language.');
  });
});

describe("ENG-7620 #16 (ENG-7623 #10): the language matcher", () => {
  const regionalSurvey = makeSurvey({
    autoSelectLanguage: true,
    languages: [
      { language: { code: "en-US" }, default: true, enabled: true },
      { language: { code: "de-DE" }, default: false, enabled: true },
    ],
  });

  test("SDK Core runs the shared matcher on mobile too: an explicit 'de' finds 'de-DE'", async () => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({ surveys: [regionalSurvey] }),
    });
    await harness.run("setLanguage", { language: "de" });

    await harness.run("track", { code: "checkout" });

    expect(harness.messages("survey.show")[0].props.languageCode).toBe("de-DE");
  });

  test("a mobile shell passes no preferred languages, so browser language does nothing there", async () => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({ surveys: [regionalSurvey] }),
    });

    await harness.run("track", { code: "checkout" });

    expect(harness.messages("survey.show")[0].props.languageCode).toBe("default");
  });

  test("the survey's language never overwrites the user's", async () => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({ surveys: [regionalSurvey] }),
      start: { preferredLanguages: ["de-DE"] },
    });

    await harness.run("track", { code: "checkout" });
    harness.receive({ type: "survey.displayCreated", id: harness.showIdOf("survey-1") });
    await harness.settle();

    expect(harness.messages("survey.show")[0].props.languageCode).toBe("de-DE");
    const { user } = harness.lastSaved() as { user: { data: { language?: string } } };
    expect(user.data.language).toBeUndefined();
  });
});
