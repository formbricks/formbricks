import { afterEach, describe, expect, test, vi } from "vitest";
import { makeActionClass, makeSurvey, makeWorkspaceState } from "@/tests/fixtures";
import { createHarness, createSetUpHarness } from "@/tests/harness";
import type { TActionClassNoCodeConfig, TActionClassPageUrlRule } from "@/types/config";

/*
 * The page-view half of the old JS Core's `checkPageUrl` (`lib/survey/no-code-action.ts`) and its URL
 * rules (`lib/common/utils.ts` `checkUrlMatch`/`handleUrlFilters`), moved to the web build. The web shell
 * sends the page URL as the web-only `checkPageUrl` command.
 */

afterEach(() => {
  vi.useRealTimers();
});

const PAGE = "https://shop.example.com/checkout/cart";

const pageViewAction = (
  urlFilters: TActionClassNoCodeConfig["urlFilters"],
  urlFiltersConnector?: "or" | "and"
) =>
  makeActionClass("New Session", {
    key: null,
    type: "noCode",
    noCodeConfig: { type: "pageView", urlFilters, urlFiltersConnector },
  });

const setUpWith = (action: ReturnType<typeof pageViewAction>, delay = 0) =>
  createSetUpHarness({
    build: "web",
    workspace: makeWorkspaceState({
      surveys: [makeSurvey({ id: "survey-1", delay, triggers: [{ actionClass: action }] })],
    }),
  });

describe("checkPageUrl", () => {
  test("a page-view action whose filters match the page shows its survey", async () => {
    const harness = await setUpWith(pageViewAction([{ value: "/checkout", rule: "contains" }]));

    const result = await harness.run("checkPageUrl", { url: PAGE });

    expect(result).toMatchObject({ ok: true });
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
    expect(harness.events("formbricks_action_tracked")).toEqual([{ action: "New Session" }]);
  });

  test("an action without filters matches every page", async () => {
    const harness = await setUpWith(pageViewAction([]));

    await harness.run("checkPageUrl", { url: PAGE });

    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test.each<[TActionClassPageUrlRule, string, boolean]>([
    ["exactMatch", PAGE, true],
    ["exactMatch", "https://shop.example.com/checkout", false],
    ["contains", "/checkout/", true],
    ["contains", "/account", false],
    ["startsWith", "https://shop.example.com", true],
    ["startsWith", "https://example.com", false],
    ["endsWith", "/cart", true],
    ["endsWith", "/checkout", false],
    ["notMatch", "https://shop.example.com/", true],
    ["notMatch", PAGE, false],
    ["notContains", "/account", true],
    ["notContains", "/checkout", false],
    ["matchesRegex", String.raw`/checkout/\w+$`, true],
    ["matchesRegex", String.raw`^/checkout`, false],
    // An invalid expression fails closed.
    ["matchesRegex", "(", false],
  ])("the %s rule with %s matches: %s", async (rule, value, shows) => {
    const harness = await setUpWith(pageViewAction([{ value, rule }]));

    await harness.run("checkPageUrl", { url: PAGE });

    expect(harness.shownSurveyIds()).toEqual(shows ? ["survey-1"] : []);
  });

  test.each<["or" | "and", boolean]>([
    ["or", true],
    ["and", false],
  ])("with the %s connector, one matching filter of two shows the survey: %s", async (connector, shows) => {
    const harness = await setUpWith(
      pageViewAction(
        [
          { value: "/checkout", rule: "contains" },
          { value: "/account", rule: "contains" },
        ],
        connector
      )
    );

    await harness.run("checkPageUrl", { url: PAGE });

    expect(harness.shownSurveyIds()).toEqual(shows ? ["survey-1"] : []);
  });

  test("leaving the page calls off a survey still waiting out its delay, so the next one can show", async () => {
    const harness = await setUpWith(pageViewAction([{ value: "/checkout", rule: "contains" }]), 10);

    await harness.run("checkPageUrl", { url: PAGE });
    await harness.run("checkPageUrl", { url: "https://shop.example.com/" });
    await harness.advance(15_000);
    expect(harness.shownSurveyIds()).toEqual([]);

    // The one-survey guard was released with it.
    await harness.run("checkPageUrl", { url: PAGE });
    await harness.advance(10_000);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("a survey still waiting from the last page does not block this page's, even listed first", async () => {
    const pageAction = (name: string, value: string) =>
      makeActionClass(name, {
        key: null,
        type: "noCode",
        noCodeConfig: { type: "pageView", urlFilters: [{ value, rule: "contains" }] },
      });
    const account = pageAction("Account", "/account");
    const checkout = pageAction("Checkout", "/checkout");
    const harness = await createSetUpHarness({
      build: "web",
      workspace: makeWorkspaceState({
        surveys: [
          makeSurvey({ id: "survey-account", triggers: [{ actionClass: account }] }),
          makeSurvey({ id: "survey-checkout", delay: 10, triggers: [{ actionClass: checkout }] }),
        ],
      }),
    });

    await harness.run("checkPageUrl", { url: PAGE });
    await harness.run("checkPageUrl", { url: "https://shop.example.com/account" });
    await harness.advance(15_000);

    expect(harness.shownSurveyIds()).toEqual(["survey-account"]);
  });

  test("leaving the page keeps a survey that is already on screen, and the guard with it", async () => {
    const harness = await setUpWith(pageViewAction([{ value: "/checkout", rule: "contains" }]));

    await harness.run("checkPageUrl", { url: PAGE });
    await harness.run("checkPageUrl", { url: "https://shop.example.com/" });
    await harness.run("checkPageUrl", { url: PAGE });

    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
    expect(harness.messages("survey.close")).toEqual([]);
  });

  test("before setup it answers not_setup and tracks nothing", async () => {
    const harness = await createHarness({ build: "web" });
    harness.start();

    const result = await harness.run("checkPageUrl", { url: PAGE });

    expect(result).toMatchObject({ error: { code: "not_setup" } });
    expect(harness.events("formbricks_action_tracked")).toEqual([]);
  });

  test("a missing url is invalid input", async () => {
    const harness = await setUpWith(pageViewAction([]));

    const result = await harness.run("checkPageUrl", {});

    expect(result).toMatchObject({ error: { code: "invalid_input" } });
    expect(harness.shownSurveyIds()).toEqual([]);
  });

  test("the mobile build has no such command", async () => {
    const harness = await createSetUpHarness({ build: "mobile", workspace: makeWorkspaceState() });

    const result = await harness.run("checkPageUrl", { url: PAGE });

    expect(result).toMatchObject({ error: { code: "unsupported" } });
  });

  test("nothing counts before start", async () => {
    const harness = await createHarness({ build: "web" });

    const id = harness.command("checkPageUrl", { url: PAGE });
    await harness.settle();

    expect(harness.resultOf(id)).toBeUndefined();
    expect(harness.sent).toEqual([]);
  });
});
