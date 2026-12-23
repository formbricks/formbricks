import { afterEach, describe, expect, test, vi } from "vitest";
import type { TStartMessage } from "@/bridge/types";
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

  test("a start without preferred languages opens the survey in its default language", async () => {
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

describe("ENG-1287: mobile shells send the device's preferred languages", () => {
  const germanEnglishSurvey = (autoSelectLanguage: boolean) =>
    makeSurvey({
      autoSelectLanguage,
      languages: [
        { language: { code: "en-US" }, default: true, enabled: true },
        { language: { code: "de-DE" }, default: false, enabled: true },
        { language: { code: "fr-FR" }, default: false, enabled: true },
      ],
    });

  const showOnMobile = async ({
    platform,
    autoSelectLanguage,
    language,
  }: {
    platform: TStartMessage["platform"];
    autoSelectLanguage: boolean;
    language?: string;
  }): Promise<string> => {
    const harness = await createSetUpHarness({
      build: "mobile",
      workspace: makeWorkspaceState({ surveys: [germanEnglishSurvey(autoSelectLanguage)] }),
      // The app's own language first, then the device's.
      start: { platform, preferredLanguages: ["it-IT", "de-CH", "en-GB"] },
    });
    if (language) await harness.run("setLanguage", { language });

    await harness.run("track", { code: "checkout" });

    return harness.messages("survey.show")[0].props.languageCode;
  };

  const MOBILE_PLATFORMS: TStartMessage["platform"][] = ["ios", "android", "react-native", "flutter"];

  test.each(MOBILE_PLATFORMS)(
    "%s: the first preferred language the survey has, when it uses the respondent's language",
    async (platform) => {
      expect(await showOnMobile({ platform, autoSelectLanguage: true })).toBe("de-DE");
    }
  );

  test.each(MOBILE_PLATFORMS)(
    "%s: setLanguage() still wins over the preferred languages",
    async (platform) => {
      expect(await showOnMobile({ platform, autoSelectLanguage: true, language: "fr-FR" })).toBe("fr-FR");
    }
  );

  test.each(MOBILE_PLATFORMS)(
    "%s: the default language when the survey doesn't use the respondent's language",
    async (platform) => {
      expect(await showOnMobile({ platform, autoSelectLanguage: false })).toBe("default");
    }
  );
});
