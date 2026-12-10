import { afterEach, describe, expect, test, vi } from "vitest";
import { makeActionClass, makeSettings, makeSurvey, makeWorkspaceState } from "@/tests/fixtures";
import type { TWorkspaceStateSettings, TWorkspaceStateSurvey } from "@/types/config";
import { setUpWeb } from "@/web/tests/web-harness";

/*
 * The props only the web renderer takes, as the old JS Core's `renderWidget` passed them. The bridge's
 * `survey.show` props dropped them (ENG-7623); the web build adds them back (a shell may add fields,
 * never change one).
 */

afterEach(() => {
  vi.useRealTimers();
});

const setUp = (
  survey: Partial<TWorkspaceStateSurvey> = {},
  settings: Partial<TWorkspaceStateSettings> = {},
  recaptchaSiteKey?: string
) => {
  const workspace = makeWorkspaceState({ surveys: [makeSurvey(survey)], settings: makeSettings(settings) });
  return setUpWeb({ workspace: { ...workspace, data: { ...workspace.data, recaptchaSiteKey } } });
};

const shownProps = async (harness: Awaited<ReturnType<typeof setUp>>, code = "checkout") => {
  await harness.run("track", { code });
  const [show] = harness.messages("survey.show");
  return show.props;
};

describe("the web renderer's props", () => {
  test("the action that fired goes out, so the response records it as meta.action", async () => {
    const harness = await setUp({
      triggers: [{ actionClass: makeActionClass("Clicked buy", { key: "buy" }) }],
    });

    expect(await shownProps(harness, "buy")).toMatchObject({ action: "Clicked buy" });
  });

  test("the visit at the moment the survey shows", async () => {
    const harness = await setUp();

    expect(await shownProps(harness)).toMatchObject({
      visit: { pagesViewed: 1, visitedUrls: ["/checkout/cart"], entryReferrer: "https://www.google.com/" },
    });
  });

  test.each<[string, Partial<TWorkspaceStateSettings>, Partial<TWorkspaceStateSurvey>, boolean]>([
    ["off by default", {}, {}, false],
    ["the workspace setting", { styling: { allowStyleOverwrite: false, pageFont: true } }, {}, true],
    [
      "a survey's own styling overrides it",
      { styling: { allowStyleOverwrite: true, pageFont: true } },
      { styling: { overwriteThemeStyling: true, pageFont: false } },
      false,
    ],
    [
      "a survey styling that predates the setting keeps the workspace's",
      { styling: { allowStyleOverwrite: true, pageFont: true } },
      { styling: { overwriteThemeStyling: true } },
      true,
    ],
  ])("page font: %s", async (_name, settings, survey, pageFont) => {
    const harness = await setUp(survey, settings);

    expect(await shownProps(harness)).toMatchObject({ pageFont });
  });

  test("spam protection applies when the workspace has a site key and the survey turned it on", async () => {
    const on = await setUp({ recaptcha: { enabled: true, threshold: 0.5 } }, {}, "site-key");
    expect(await shownProps(on)).toMatchObject({
      recaptchaSiteKey: "site-key",
      isSpamProtectionEnabled: true,
    });

    const offForSurvey = await setUp({ recaptcha: { enabled: false } }, {}, "site-key");
    expect(await shownProps(offForSurvey)).toMatchObject({ isSpamProtectionEnabled: false });

    const noKey = await setUp({ recaptcha: { enabled: true } });
    expect(await shownProps(noKey)).toMatchObject({ isSpamProtectionEnabled: false });
  });
});
