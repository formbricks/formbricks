import { describe, expect, test, vi } from "vitest";
import type { TShowConditionGroup } from "@formbricks/types/show-conditions";
import { APP_URL, WORKSPACE_ID, inMinutes } from "@/tests/fixtures";
import { type THarness, createHarness, isEnvironmentRequest } from "@/tests/harness";
import { DESKTOP, FRESH_STORAGE, PAGE, pageAt, setUpWeb, webMessages } from "@/web/tests/web-harness";
import { feedbackButton, shownCreativeIds, workspaceWith } from "./__mocks__/creatives-setup";

describe("what the page shows", () => {
  test("setup shows the creatives the state delivers", async () => {
    const harness = await setUpWeb({ workspace: workspaceWith([feedbackButton()]) });

    await harness.run("checkPageUrl", { url: PAGE.url });

    expect(shownCreativeIds(harness)).toEqual(["creative-1"]);
  });

  test("a malformed survey URL logs only the error kind when applying a language", async () => {
    const button = feedbackButton({
      destination: { type: "survey", surveyId: "survey-1", opensAs: "newTab", url: "private input" },
    });
    const harness = await setUpWeb({ workspace: workspaceWith([button]) });

    await harness.run("setLanguage", { language: "de-AT" });
    const result = await harness.run("redrawCreatives", {});

    expect(result).toMatchObject({ ok: true });
    expect(harness.logs("error")).toContain("Could not show creatives: TypeError");
  });

  test("an unchanged page view sends nothing new", async () => {
    const harness = await setUpWeb({ workspace: workspaceWith([feedbackButton()]) });

    await harness.run("checkPageUrl", { url: PAGE.url });
    await harness.run("checkPageUrl", { url: PAGE.url });

    expect(webMessages(harness, "creatives.show")).toHaveLength(1);
  });

  test("appears at its start time and goes at its end time", async () => {
    const harness = await setUpWeb({
      workspace: workspaceWith([feedbackButton({ startAt: inMinutes(2), endAt: inMinutes(5) })]),
    });

    await harness.run("checkPageUrl", { url: PAGE.url });
    expect(shownCreativeIds(harness) ?? []).toEqual([]);

    await harness.advance(2 * 60_000);
    expect(shownCreativeIds(harness)).toEqual(["creative-1"]);

    await harness.advance(3 * 60_000);
    expect(shownCreativeIds(harness)).toEqual([]);
  });

  test("checks Show when against the page facts the shell sent", async () => {
    const onPlans: TShowConditionGroup = {
      id: "root",
      connector: "and",
      conditions: [
        {
          id: "url",
          leftOperand: { type: "page", value: "currentUrl" },
          operator: "contains",
          rightOperand: { type: "static", value: "/plans" },
        },
      ],
    };
    const harness = await setUpWeb({ workspace: workspaceWith([feedbackButton({ conditions: onPlans })]) });

    await harness.run("checkPageUrl", { url: PAGE.url });
    expect(shownCreativeIds(harness) ?? []).toEqual([]);

    harness.receive({ type: "page.facts", page: pageAt("/plans") });
    await harness.run("checkPageUrl", { url: pageAt("/plans").url });
    expect(shownCreativeIds(harness)).toEqual(["creative-1"]);
  });

  test("shows a creative on an action once it fires on the page, until the next page", async () => {
    const harness = await setUpWeb({
      workspace: workspaceWith([feedbackButton({ showOn: "action", triggers: ["checkout"] })]),
    });

    await harness.run("checkPageUrl", { url: PAGE.url });
    expect(shownCreativeIds(harness) ?? []).toEqual([]);

    await harness.run("track", { code: "checkout" });
    expect(shownCreativeIds(harness)).toEqual(["creative-1"]);

    harness.receive({ type: "page.facts", page: pageAt("/plans") });
    await harness.run("checkPageUrl", { url: pageAt("/plans").url });
    expect(shownCreativeIds(harness)).toEqual([]);
  });

  test("rolls the share of visitors once and keeps it in the browser's local storage", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.3);
    const harness = await setUpWeb({ workspace: workspaceWith([feedbackButton({ displayPercentage: 50 })]) });

    await harness.run("checkPageUrl", { url: PAGE.url });

    expect(shownCreativeIds(harness)).toEqual(["creative-1"]);
    const saved = webMessages(harness, "web.storage.save").find(
      ({ key }) => key === "formbricks-creative-share"
    );
    expect(saved).toMatchObject({ area: "local" });
    expect(JSON.parse(saved?.value ?? "{}")).toEqual({ "creative-1": 30 });
  });

  test("at start the cached state's creatives show, and a failed refresh takes them off again", async () => {
    const first = await setUpWeb({ workspace: workspaceWith([feedbackButton()]) });
    const saved = first.lastSaved() as { workspace: { expiresAt: string } };
    saved.workspace.expiresAt = inMinutes(-1);

    const harness = await createHarness({ build: "web" });
    harness.route(isEnvironmentRequest, () => ({ status: 500, body: "" }));
    harness.start({ platform: "web-shell", saved: JSON.stringify(saved) });
    harness.receive({ type: "web.start", device: DESKTOP, page: PAGE, stored: FRESH_STORAGE });
    await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL }, 60_000);

    expect(webMessages(harness, "creatives.show").map(({ views }) => views.map(({ id }) => id))).toEqual([
      ["creative-1"],
      [],
    ]);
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

    const shownLabel = (harness: THarness): unknown =>
      (webMessages(harness, "creatives.show").at(-1)?.views[0] as { label?: unknown } | undefined)?.label;

    test("setLanguage relabels a creative once the shell asks for a redraw", async () => {
      const harness = await setUpWeb({ workspace: workspaceWith([bilingualButton]) });
      await harness.run("checkPageUrl", { url: PAGE.url });
      expect(shownLabel(harness)).toBe("Feedback");

      await harness.run("setLanguage", { language: "de-AT" });
      await harness.run("redrawCreatives", {});

      expect(shownLabel(harness)).toBe("Feedback geben");
    });

    test("hides a creative when its survey lacks the language the site set", async () => {
      const harness = await setUpWeb({ workspace: workspaceWith([bilingualButton]) });

      await harness.run("setLanguage", { language: "fr-FR" });
      await harness.run("redrawCreatives", {});

      expect(shownCreativeIds(harness) ?? []).toEqual([]);
    });
  });
});
