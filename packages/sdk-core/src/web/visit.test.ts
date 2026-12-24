import { afterEach, describe, expect, test, vi } from "vitest";
import type { TShowConditionGroup } from "@formbricks/types/show-conditions";
import { APP_URL, WORKSPACE_ID, makeSurvey, makeWorkspaceState } from "@/tests/fixtures";
import { type THarness, createHarness } from "@/tests/harness";
import type { TPageFacts, TVisitEvent } from "@/web/messages";
import {
  DESKTOP,
  FRESH_STORAGE,
  PAGE,
  lastStored,
  pageAt,
  setUpWeb,
  webMessages,
} from "@/web/tests/web-harness";

/*
 * The visit rules and show conditions (ENG-3568, ENG-3875, ENG-3926, ENG-7430), moved from the old JS
 * Core's `lib/visit/*` and `lib/survey/show-conditions.ts`. The web shell reads sessionStorage and the
 * page and sends `visit` messages; SDK Core keeps the visit and saves it back through the shell.
 */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const VISIT_KEY = "formbricks-visit";

interface TStoredVisit {
  pageViews: number;
  path: string[];
  uniquePaths: string[];
  entryReferrer: string;
  accumulatedMs: number;
  pageStartedAt: number | null;
  utm?: Record<string, string>;
}

const storedVisit = (harness: THarness): TStoredVisit => {
  const value = lastStored(harness, VISIT_KEY);
  if (!value) throw new Error("no visit was saved");
  return JSON.parse(value) as TStoredVisit;
};

/** A page change, sent with the visit as SDK Core last saved it, as the shell reads it back. */
const visit = (harness: THarness, event: TVisitEvent, page: TPageFacts) => {
  harness.receive({ type: "visit", event, page, stored: lastStored(harness, VISIT_KEY) ?? null });
};

const setUp = (options: Parameters<typeof setUpWeb>[0] extends infer T ? Partial<T> : never = {}) =>
  setUpWeb({ workspace: makeWorkspaceState(), ...options });

describe("the visit", () => {
  test("setup counts the landing page, with its referrer", async () => {
    const harness = await setUp();

    expect(storedVisit(harness)).toMatchObject({
      pageViews: 1,
      path: ["/checkout/cart"],
      uniquePaths: ["/checkout/cart"],
      entryReferrer: "https://www.google.com/",
    });
    expect(webMessages(harness, "web.storage.save").at(-1)).toMatchObject({
      area: "session",
      key: VISIT_KEY,
    });
  });

  test("a multi-page site's next page adds to the visit the shell read", async () => {
    const first = await setUp();
    const saved = lastStored(first, VISIT_KEY) ?? null;

    const second = await setUp({ page: pageAt("/plans"), stored: { ...FRESH_STORAGE, [VISIT_KEY]: saved } });

    expect(storedVisit(second)).toMatchObject({ pageViews: 2, path: ["/checkout/cart", "/plans"] });
  });

  test("an SPA navigation counts only when the path changes; replaceState corrects the path", async () => {
    const harness = await setUp();

    visit(harness, "navigation", pageAt("/checkout/cart", "?step=2"));
    expect(storedVisit(harness).pageViews).toBe(1);

    visit(harness, "navigation", pageAt("/plans"));
    visit(harness, "replace", pageAt("/plans/basic"));
    expect(storedVisit(harness)).toMatchObject({
      pageViews: 2,
      path: ["/checkout/cart", "/plans/basic"],
      uniquePaths: ["/checkout/cart", "/plans/basic"],
    });
  });

  test("time on site leaves out the time the page was hidden away", async () => {
    const harness = await setUp();

    await harness.advance(10_000);
    visit(harness, "hide", PAGE);
    await harness.advance(60_000);
    visit(harness, "restore", PAGE);

    const { pageViews, accumulatedMs } = storedVisit(harness);
    expect(pageViews).toBe(2);
    // Setup's own answer takes a millisecond of the fake clock.
    expect(accumulatedMs).toBeGreaterThanOrEqual(10_000);
    expect(accumulatedMs).toBeLessThan(11_000);
  });

  test("a visit the site cleared starts over on the next navigation, without an entry referrer", async () => {
    const harness = await setUp();

    harness.receive({ type: "visit", event: "navigation", page: pageAt("/plans"), stored: null });

    expect(storedVisit(harness)).toMatchObject({ pageViews: 1, path: ["/plans"], entryReferrer: "" });
  });

  test("keeps the landing page's campaign, replaced only by another campaign as a whole", async () => {
    const harness = await setUp({ page: pageAt("/", "?utm_source=news&utm_campaign=spring") });

    visit(harness, "navigation", pageAt("/plans"));
    expect(storedVisit(harness).utm).toEqual({ utmSource: "news", utmCampaign: "spring" });

    visit(harness, "navigation", pageAt("/pricing", "?utm_source=ads"));
    expect(storedVisit(harness).utm).toEqual({ utmSource: "ads" });
  });

  test("with storage blocked there is no visit, and nothing is saved", async () => {
    const harness = await setUp({ stored: {} });

    // The shell could not read the key, so it sends none.
    harness.receive({ type: "visit", event: "navigation", page: pageAt("/plans") });

    expect(webMessages(harness, "web.storage.save")).toEqual([]);
  });

  test("page changes before setup are not counted: the visit starts with setup", async () => {
    const harness = await createHarness({ build: "web" });
    harness.serve({ workspace: makeWorkspaceState() });
    harness.start({ platform: "web-shell" });
    harness.receive({ type: "web.start", device: DESKTOP, page: PAGE, stored: FRESH_STORAGE });
    harness.receive({ type: "visit", event: "navigation", page: pageAt("/plans"), stored: null });
    expect(webMessages(harness, "web.storage.save")).toEqual([]);

    await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL });

    expect(storedVisit(harness)).toMatchObject({ pageViews: 1, path: ["/plans"] });
  });

  test("in debug mode each counted page is reported with the device", async () => {
    const harness = await setUp({ start: { debug: true } });

    visit(harness, "navigation", pageAt("/plans"));

    const visits = harness
      .events("formbricks_debug")
      .filter((event) => (event as { type: string }).type === "visit");
    expect(visits).toHaveLength(2);
    expect(visits.at(-1)).toMatchObject({
      visit: { pagesViewed: 2 },
      device: { deviceType: "desktop", browser: "chrome", screenWidth: 1280 },
    });
  });
});

const onPlansPage = {
  id: "url",
  leftOperand: { type: "page" as const, value: "currentUrl" as const },
  operator: "contains" as const,
  rightOperand: { type: "static" as const, value: "/plans" },
};
const twoPages = {
  id: "pages",
  leftOperand: { type: "visit" as const, value: "pagesViewed" as const },
  operator: "isGreaterThanOrEqual" as const,
  rightOperand: { type: "static" as const, value: 2 },
};
const onPhone = {
  id: "device",
  leftOperand: { type: "device" as const, value: "deviceType" as const },
  operator: "equals" as const,
  rightOperand: { type: "static" as const, value: "phone" },
};
const rule = (...conditions: TShowConditionGroup["conditions"]): TShowConditionGroup => ({
  id: "root",
  connector: "and",
  conditions,
});

const setUpWithConditions = (
  showConditions: TShowConditionGroup,
  options: Partial<Parameters<typeof setUpWeb>[0]> = {}
) => setUpWeb({ workspace: makeWorkspaceState({ surveys: [makeSurvey({ showConditions })] }), ...options });

describe("show conditions", () => {
  test("a survey shows once the page and the visit match", async () => {
    const harness = await setUpWithConditions(rule(onPlansPage, twoPages));

    await harness.run("track", { code: "checkout" });
    expect(harness.shownSurveyIds()).toEqual([]);

    visit(harness, "navigation", pageAt("/plans"));
    await harness.run("track", { code: "checkout" });
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("the device comes from the shell's navigator facts", async () => {
    const iPhone = {
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148 Safari/604.1",
      maxTouchPoints: 5,
    };
    const onDesktop = await setUpWithConditions(rule(onPhone));
    await onDesktop.run("track", { code: "checkout" });
    expect(onDesktop.shownSurveyIds()).toEqual([]);

    const onIPhone = await setUpWithConditions(rule(onPhone), { device: iPhone });
    await onIPhone.run("track", { code: "checkout" });
    expect(onIPhone.shownSurveyIds()).toEqual(["survey-1"]);
    expect(DESKTOP.maxTouchPoints).toBe(0);
  });

  test("checked again right before a delayed survey shows: an SPA that left the page drops it", async () => {
    const harness = await setUpWeb({
      workspace: makeWorkspaceState({
        surveys: [makeSurvey({ delay: 5, showConditions: rule(onPlansPage) })],
      }),
      page: pageAt("/plans"),
    });

    harness.command("track", { code: "checkout" });
    await harness.advance(100);
    harness.receive({ type: "page.facts", page: pageAt("/account") });
    await harness.advance(6_000);

    expect(harness.shownSurveyIds()).toEqual([]);
    // The one-survey guard was released with it.
    harness.receive({ type: "page.facts", page: pageAt("/plans") });
    await harness.run("track", { code: "checkout" });
    await harness.advance(6_000);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("malformed stored conditions skip the survey instead of throwing", async () => {
    const malformed = { id: "root", connector: "and" } as unknown as TShowConditionGroup;
    const harness = await setUpWithConditions(malformed);

    const result = await harness.run("track", { code: "checkout" });

    expect(result).toMatchObject({ ok: true });
    expect(harness.shownSurveyIds()).toEqual([]);
    expect(harness.logs("error")).toContain(
      'Survey "survey-1" skipped: its show conditions could not be read. TypeError'
    );
  });

  test("in debug mode the outcome goes out with each condition's result", async () => {
    const harness = await setUpWithConditions(rule(onPlansPage), { start: { debug: true } });

    await harness.run("track", { code: "checkout" });

    expect(harness.events("formbricks_debug")).toContainEqual(
      expect.objectContaining({
        type: "survey",
        surveyId: "survey-1",
        outcome: "conditionsFailed",
        conditions: expect.objectContaining({
          results: [{ conditionId: "url", actual: PAGE.url, passed: false }],
        }),
      })
    );
  });
});
