// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from "vitest";
import { type TCreativePayload } from "@formbricks/creatives";
import type { TShowConditionGroup, TShowConditionSingle } from "@formbricks/types/show-conditions";
import { setAppearance } from "@/lib/common/appearance";
import { Config } from "@/lib/common/config";
import { setIsSetup } from "@/lib/common/status";
import { reconcileCreatives, showCachedCreatives } from "@/lib/creatives/creatives";
import { trackAction } from "@/lib/survey/action";
import { mockSurvey } from "@/lib/survey/tests/__mocks__/widget.mock";
import {
  getOpenSurveyIds,
  loadFormbricksSurveysExternally,
  openSurveyForCreative,
} from "@/lib/survey/widget";
import { resetDeviceCache } from "@/lib/visit/device";
import { recordNavigation, recordPageLoad } from "@/lib/visit/visit-store";
import type { TConfig, TWorkspaceStateSurvey } from "@/types/config";
import {
  NOW,
  browserStorage,
  feedbackButton,
  sendEvents,
  shownButtons,
  tabStorage,
} from "./__mocks__/creatives-setup";

vi.mock("@/lib/survey/widget", () => ({
  getOpenSurveyIds: vi.fn(() => []),
  openSurveyForCreative: vi.fn(() => Promise.resolve(true)),
  loadFormbricksSurveysExternally: vi.fn(() => Promise.resolve({})),
}));

let state: {
  creatives: TCreativePayload[];
  surveys: TWorkspaceStateSurvey[];
  clockOffset?: number;
  language?: string;
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  setIsSetup(true);
  window.history.replaceState({}, "", "/");
  sendEvents.mockClear();
  vi.stubGlobal("fetch", sendEvents);
  // Node's own `localStorage` global shadows jsdom's, so storage is a stand-in.
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => browserStorage.get(key) ?? null,
    setItem: (key: string, value: string) => browserStorage.set(key, value),
    clear: () => browserStorage.clear(),
  });
  tabStorage.clear();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => tabStorage.get(key) ?? null,
    setItem: (key: string, value: string) => tabStorage.set(key, value),
  });
  state = { creatives: [feedbackButton()], surveys: [mockSurvey] };
  vi.spyOn(Config, "getInstance").mockReturnValue({
    get: () =>
      ({
        appUrl: "https://app.formbricks.test",
        workspaceId: "clws1234567890123456789012",
        workspace: {
          expiresAt: new Date(NOW + 3_600_000),
          clockOffset: state.clockOffset,
          data: { surveys: state.surveys, actionClasses: [], creatives: state.creatives, settings: {} },
        },
        user: { data: { language: state.language } },
      }) as unknown as TConfig,
  } as unknown as Config);
});

describe("reconcileCreatives", () => {
  test("shows the creatives the cached state delivers", () => {
    reconcileCreatives();

    expect(shownButtons().map((button) => button.textContent)).toEqual(["Feedback"]);
  });

  test("shows nothing before setup", () => {
    setIsSetup(false);

    reconcileCreatives();

    expect(shownButtons()).toEqual([]);
  });

  test("at SDK start, shows the cached state's creatives before setup has refreshed it, schedule applied", () => {
    setIsSetup(false);
    state.creatives = [
      feedbackButton(),
      feedbackButton({ id: "creative-later", startAt: new Date(NOW + 3_600_000).toISOString() }),
    ];

    showCachedCreatives();

    expect(document.querySelectorAll("[data-formbricks-creative]")).toHaveLength(1);
    expect(document.querySelector('[data-formbricks-creative="creative-1"]')).not.toBeNull();
  });

  test("takes a cached creative off at its end time while setup still waits for its refresh", async () => {
    setIsSetup(false);
    state.creatives = [feedbackButton({ endAt: new Date(NOW + 1_000).toISOString() })];

    showCachedCreatives();
    expect(shownButtons()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(shownButtons()).toHaveLength(0);
  });

  test("leaves a creative that is still shown in place on the next page view", () => {
    reconcileCreatives();
    const [button] = shownButtons();
    button.focus();

    reconcileCreatives();

    expect(shownButtons()).toEqual([button]);
    expect(button.isConnected).toBe(true);
  });

  test("takes a creative off the page once a refreshed state no longer delivers it", () => {
    reconcileCreatives();
    state.creatives = [];

    reconcileCreatives();

    expect(shownButtons()).toEqual([]);
  });

  test("puts a creative back when the page removed it", () => {
    reconcileCreatives();
    document.body.replaceChildren();

    reconcileCreatives();

    expect(shownButtons()).toHaveLength(1);
  });

  test("appears at its start time and goes at its end time, to the minute", async () => {
    state.creatives = [
      feedbackButton({ startAt: "2026-10-20T02:00:00.000Z", endAt: "2026-10-20T04:00:00.000Z" }),
    ];

    reconcileCreatives();
    expect(shownButtons()).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(59_999);
    expect(shownButtons()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(shownButtons()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(2 * 3_600_000 - 1);
    expect(shownButtons()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(shownButtons()).toHaveLength(0);
  });

  test("keeps the schedule on the server's clock when the device clock is off", () => {
    // The device reads 01:49 while the server already reads 01:59... and the state says 10 min.
    state.clockOffset = 10 * 60_000;
    state.creatives = [feedbackButton({ startAt: "2026-10-20T02:05:00.000Z" })];

    reconcileCreatives();

    expect(shownButtons()).toHaveLength(1);
  });

  test("rolls the share of visitors once and keeps it in the browser", () => {
    state.creatives = [feedbackButton({ displayPercentage: 50 })];

    reconcileCreatives();

    const rolls = JSON.parse(window.localStorage.getItem("formbricks-creative-share") ?? "{}") as Record<
      string,
      number
    >;
    expect(Object.keys(rolls)).toEqual(["creative-1"]);
    expect(shownButtons()).toHaveLength(rolls["creative-1"] < 50 ? 1 : 0);
  });
});

/** ENG-4002: Show on, and Show when checked against this page, this visit and this device. */
describe("show on and show when", () => {
  const IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
  const MAC_CHROME =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

  const when = (condition: TShowConditionSingle): TShowConditionGroup => ({
    id: "group",
    connector: "and",
    conditions: [condition],
  });

  const urlContains = (value: string): TShowConditionSingle => ({
    id: "url",
    leftOperand: { type: "page", value: "currentUrl" },
    operator: "contains",
    rightOperand: { type: "static", value },
  });

  const visitStorage = new Map<string, string>();

  beforeEach(() => {
    resetDeviceCache();
    visitStorage.clear();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => visitStorage.get(key) ?? null,
      setItem: (key: string, value: string) => visitStorage.set(key, value),
    });
  });

  const onDevice = (userAgent: string): void => {
    vi.stubGlobal("navigator", { userAgent, maxTouchPoints: 0 });
  };

  test("checks Show when on every page view, against the page's own URL", () => {
    state.creatives = [feedbackButton({ conditions: when(urlContains("/pricing")) })];

    reconcileCreatives();
    expect(shownButtons()).toHaveLength(0);

    window.history.pushState({}, "", "/pricing?plan=pro");
    reconcileCreatives();
    expect(shownButtons()).toHaveLength(1);

    window.history.pushState({}, "", "/blog");
    reconcileCreatives();
    expect(shownButtons()).toHaveLength(0);
  });

  test("checks the device type the SDK detects, however wide the window is", () => {
    state.creatives = [
      feedbackButton({
        conditions: when({
          id: "device",
          leftOperand: { type: "device", value: "deviceType" },
          operator: "doesNotEqual",
          rightOperand: { type: "static", value: "phone" },
        }),
      }),
    ];
    // jsdom's window is 1024 px wide: past the 768 px phone breakpoint either way.
    onDevice(IPHONE);
    reconcileCreatives();
    expect(shownButtons()).toHaveLength(0);

    resetDeviceCache();
    onDevice(MAC_CHROME);
    reconcileCreatives();
    expect(shownButtons()).toHaveLength(1);
  });

  test("checks visit conditions against this tab's visit", () => {
    state.creatives = [
      feedbackButton({
        conditions: when({
          id: "pages",
          leftOperand: { type: "visit", value: "pagesViewed" },
          operator: "isGreaterThanOrEqual",
          rightOperand: { type: "static", value: 2 },
        }),
      }),
    ];
    recordPageLoad("/", "");

    reconcileCreatives();
    expect(shownButtons()).toHaveLength(0);

    window.history.pushState({}, "", "/plans");
    recordNavigation("/plans");
    reconcileCreatives();
    expect(shownButtons()).toHaveLength(1);
  });

  test("shows a creative on an action once that action fires on the page, until the next page", async () => {
    state.creatives = [feedbackButton({ showOn: "action", triggers: ["Started checkout"] })];

    reconcileCreatives();
    expect(shownButtons()).toHaveLength(0);

    await trackAction("Opened pricing");
    expect(shownButtons()).toHaveLength(0);

    await trackAction("Started checkout");
    expect(shownButtons()).toHaveLength(1);

    // A query or hash change is the same page; a new path is the next page view.
    window.history.pushState({}, "", "/?step=2#billing");
    reconcileCreatives();
    expect(shownButtons()).toHaveLength(1);

    window.history.pushState({}, "", "/thank-you");
    reconcileCreatives();
    expect(shownButtons()).toHaveLength(0);
  });

  test("still applies Show when to a creative its action showed", async () => {
    state.creatives = [
      feedbackButton({
        showOn: "action",
        triggers: ["Started checkout"],
        conditions: when(urlContains("/checkout")),
      }),
    ];

    await trackAction("Started checkout");
    expect(shownButtons()).toHaveLength(0);

    window.history.pushState({}, "", "/checkout");
    reconcileCreatives();
    await trackAction("Started checkout");
    expect(shownButtons()).toHaveLength(1);
  });
});

/** ENG-3998: a creative follows the survey's appearance, which the host sets with setAppearance. */
describe("appearance", () => {
  const appearanceOf = (): string | null => shownButtons()[0]?.getAttribute("data-appearance") ?? null;

  test("draws in the appearance the host set, and redraws when it changes", () => {
    setAppearance("dark");
    reconcileCreatives();
    expect(appearanceOf()).toBe("dark");

    setAppearance("light");
    reconcileCreatives();
    expect(appearanceOf()).toBe("light");
  });

  test("with system, follows the visitor's setting and switches with it", () => {
    let listener: (() => void) | undefined;
    const scheme = {
      matches: true,
      addEventListener: (_type: string, callback: () => void) => {
        listener = callback;
      },
      removeEventListener: vi.fn(),
    };
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => scheme)
    );

    setAppearance("system");
    reconcileCreatives();
    expect(appearanceOf()).toBe("dark");

    scheme.matches = false;
    listener?.();
    expect(appearanceOf()).toBe("light");
  });
});

describe("language (ENG-4003)", () => {
  const english = { default: true, enabled: true, language: { code: "en-US", alias: null } };
  const german = { default: false, enabled: true, language: { code: "de-DE", alias: null } };
  // As the server precomputes `en-US` (default) and `de-DE` for the page.
  const englishAndGerman = {
    keys: { "en-us": "default", en: "default", "de-de": "de-DE", de: "de-DE" },
    bases: { en: "default", de: "de-DE" },
  };
  const bilingualButton = feedbackButton({
    languages: [english, german],
    languageMatch: englishAndGerman,
    surveyLanguageMatch: englishAndGerman,
    content: { label: { "en-US": "Feedback", "de-DE": "Feedback geben" }, icon: null },
  });

  beforeEach(() => {
    vi.mocked(loadFormbricksSurveysExternally).mockClear();
  });

  test("labels a creative in the language the site set", () => {
    state = { creatives: [bilingualButton], surveys: [mockSurvey], language: "de-DE" };

    reconcileCreatives();

    expect(shownButtons().map((button) => button.textContent)).toEqual(["Feedback geben"]);
    expect(loadFormbricksSurveysExternally).not.toHaveBeenCalled();
  });

  test("decides a regional variant on the page at once, without loading the surveys bundle", () => {
    state = { creatives: [bilingualButton], surveys: [mockSurvey], language: "de-AT" };

    reconcileCreatives();

    // Drawn once, in German: `de-AT` reaches the creative's and its survey's `de-DE` with nothing to load.
    expect(shownButtons().map((button) => button.textContent)).toEqual(["Feedback geben"]);
    expect(loadFormbricksSurveysExternally).not.toHaveBeenCalled();
  });

  test("hides a creative at once when its survey lacks the language the site set", () => {
    state = { creatives: [bilingualButton], surveys: [mockSurvey], language: "fr-FR" };

    reconcileCreatives();

    expect(shownButtons()).toEqual([]);
    expect(loadFormbricksSurveysExternally).not.toHaveBeenCalled();
  });
});

describe("pressing a creative", () => {
  test("opens its popup survey through the click path, closing whatever survey is open", () => {
    vi.mocked(getOpenSurveyIds).mockReturnValue(["other-survey"]);
    reconcileCreatives();

    shownButtons()[0].click();

    expect(openSurveyForCreative).toHaveBeenCalledWith(mockSurvey, "creative-1", ["other-survey"]);
  });

  test("does nothing while its own survey is open", () => {
    vi.mocked(getOpenSurveyIds).mockReturnValue([mockSurvey.id]);
    reconcileCreatives();

    shownButtons()[0].click();

    expect(openSurveyForCreative).not.toHaveBeenCalled();
  });

  test("leaves a feedback button on the page after it opened its survey, through the answer and the next page view", () => {
    vi.mocked(getOpenSurveyIds).mockReturnValue([]);
    reconcileCreatives();
    const host = document.querySelector("[data-formbricks-creative]");

    shownButtons()[0].click();
    // The survey is open, then answered and closed; the state refreshes, then the next page.
    vi.mocked(getOpenSurveyIds).mockReturnValue([mockSurvey.id]);
    reconcileCreatives();
    vi.mocked(getOpenSurveyIds).mockReturnValue([]);
    reconcileCreatives();
    window.history.pushState({}, "", "/thanks");
    reconcileCreatives();

    expect(openSurveyForCreative).toHaveBeenCalledTimes(1);
    expect(host?.isConnected).toBe(true);
    expect(shownButtons()).toHaveLength(1);
  });

  test("opens a link Destination in a new tab", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    state.creatives = [feedbackButton({ destination: { type: "link", url: "https://example.com/help" } })];
    reconcileCreatives();

    shownButtons()[0].click();

    expect(open).toHaveBeenCalledWith("https://example.com/help", "_blank", "noopener");
    expect(openSurveyForCreative).not.toHaveBeenCalled();
  });
});
