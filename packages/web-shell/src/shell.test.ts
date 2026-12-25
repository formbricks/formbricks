import { describe, expect, test, vi } from "vitest";
import { APP_URL, WORKSPACE_ID, makeSurvey } from "@/tests/fixtures";
import { type TEventHandler, createFakeRenderer, lastRender, openPage, settle } from "@/tests/page";
import { CHECKOUT, workspaceWith } from "./__mocks__/shell-setup";

/*
 * The web shell's side of the journey: setup, identify, track, a survey shows, storage, and the renderer
 * with its nonce, prefetch and live region. Each test drives `window.formbricks` on a fresh page with the
 * real SDK Core web build inside.
 */

describe("a survey shows", () => {
  test("track shows the survey through the renderer, with the shown event first", async () => {
    const renderer = createFakeRenderer();
    window.formbricksSurveys = renderer;
    const page = await openPage({ workspace: workspaceWith() });
    const shown = vi.fn<TEventHandler<"formbricks_survey_shown">>();
    page.formbricks.on("formbricks_survey_shown", shown);
    await page.setup();

    await page.formbricks.track("checkout");
    await settle();

    expect(renderer.renderSurvey).toHaveBeenCalledTimes(1);
    expect(lastRender(renderer)).toMatchObject({
      survey: { id: "survey-1" },
      appUrl: APP_URL,
      workspaceId: WORKSPACE_ID,
      languageCode: "default",
      placement: "bottomRight",
      overlay: "none",
      clickOutside: true,
      isBrandingEnabled: true,
      appearance: "light",
    });
    expect(shown).toHaveBeenCalledWith({ surveyId: "survey-1" });
  });

  test("the renderer's callbacks reach SDK Core: the display is saved and the events go out in order", async () => {
    const renderer = createFakeRenderer();
    window.formbricksSurveys = renderer;
    const page = await openPage({ workspace: workspaceWith() });
    const events: string[] = [];
    for (const name of [
      "formbricks_survey_shown",
      "formbricks_response_submitted",
      "formbricks_survey_closed",
    ] as const) {
      page.formbricks.on(name, (payload) => events.push(`${name} ${JSON.stringify(payload)}`));
    }
    await page.setup();
    await page.formbricks.track("checkout");
    await settle();

    const render = lastRender(renderer);
    render.onDisplayCreated();
    render.onResponseCreated("response-1");
    render.onFinished("response-1");
    render.onClose();
    await settle();

    const user = page.saved()?.user as { data: { displays: { surveyId: string }[]; responses: string[] } };
    expect(user.data.displays.map((display) => display.surveyId)).toEqual(["survey-1"]);
    expect(user.data.responses).toEqual(["survey-1"]);
    expect(events).toEqual([
      'formbricks_survey_shown {"surveyId":"survey-1"}',
      'formbricks_response_submitted {"surveyId":"survey-1","responseId":"response-1","finished":false}',
      'formbricks_response_submitted {"surveyId":"survey-1","responseId":"response-1","finished":true}',
      'formbricks_survey_closed {"surveyId":"survey-1"}',
    ]);
    expect(document.getElementById("formbricks-modal-container")).toBeNull();
    expect(renderer.removeCustomCss).toHaveBeenCalled();
  });

  test("after a close, the next trigger shows again", async () => {
    const renderer = createFakeRenderer();
    window.formbricksSurveys = renderer;
    const page = await openPage({ workspace: workspaceWith() });
    await page.setup();
    await page.formbricks.track("checkout");
    await settle();

    await page.formbricks.track("checkout");
    await settle();
    expect(renderer.renderSurvey).toHaveBeenCalledTimes(1);

    lastRender(renderer).onClose();
    await settle();
    await page.formbricks.track("checkout");
    await settle();
    expect(renderer.renderSurvey).toHaveBeenCalledTimes(2);
  });

  // ENG-8211: the renderer closes 1 s after the close press, and reports the response only once its save
  // returns, so a slow save lands after `onClose`.
  test("a response saved after the close still counts, and a show-until-responded survey stays away", async () => {
    const renderer = createFakeRenderer();
    window.formbricksSurveys = renderer;
    const page = await openPage({
      workspace: workspaceWith(makeSurvey("survey-1", CHECKOUT, { displayOption: "displayMultiple" })),
    });
    const submitted = vi.fn<TEventHandler<"formbricks_response_submitted">>();
    page.formbricks.on("formbricks_response_submitted", submitted);
    await page.setup();
    await page.formbricks.track("checkout");
    await settle();

    const render = lastRender(renderer);
    render.onClose();
    await settle();
    render.onResponseCreated("response-1");
    await settle();
    await page.formbricks.track("checkout");
    await settle();

    const user = page.saved()?.user as { data: { responses: string[] } };
    expect(user.data.responses).toEqual(["survey-1"]);
    expect(submitted).toHaveBeenCalledWith({
      surveyId: "survey-1",
      responseId: "response-1",
      finished: false,
    });
    expect(renderer.renderSurvey).toHaveBeenCalledTimes(1);
  });

  test("loads the renderer script on the first show and renders once it is ready", async () => {
    const page = await openPage({ workspace: workspaceWith() });
    await page.setup();
    await page.formbricks.track("checkout");
    await settle();

    const script = document.querySelector<HTMLScriptElement>('script[src*="surveys.umd.cjs"]');
    expect(script?.src).toBe(`${APP_URL}/js/surveys.umd.cjs?v=dev`);
    const renderer = createFakeRenderer();
    window.formbricksSurveys = renderer;
    script?.dispatchEvent(new Event("load"));
    await settle();

    expect(renderer.renderSurvey).toHaveBeenCalledTimes(1);
  });

  test("a renderer that fails to load ends the show, and the next trigger tries a new URL", async () => {
    const page = await openPage({ workspace: workspaceWith() });
    await page.setup();
    await page.formbricks.track("checkout");
    await settle();
    document.querySelector('script[src*="surveys.umd.cjs"]')?.dispatchEvent(new Event("error"));
    await settle();

    await page.formbricks.track("checkout");
    await settle();

    const scripts = [...document.querySelectorAll<HTMLScriptElement>('script[src*="surveys.umd.cjs"]')];
    expect(scripts).toHaveLength(2);
    expect(scripts[1].src).toMatch(/surveys\.umd\.cjs\?v=dev&retry=\d+$/);
  });

  test("a renderer that throws ends the show, and the next trigger shows", async () => {
    const renderer = createFakeRenderer();
    renderer.renderSurvey.mockImplementationOnce(() => {
      throw new Error("boom");
    });
    window.formbricksSurveys = renderer;
    const page = await openPage({ workspace: workspaceWith() });
    await page.setup();
    await page.formbricks.track("checkout");
    await settle();

    await page.formbricks.track("checkout");
    await settle();

    expect(renderer.renderSurvey).toHaveBeenCalledTimes(2);
  });

  test("setAppearance while a survey is open switches it in place", async () => {
    const renderer = createFakeRenderer();
    window.formbricksSurveys = renderer;
    const page = await openPage({ workspace: workspaceWith() });
    await page.setup();
    await page.formbricks.track("checkout");
    await settle();

    page.formbricks.setAppearance("dark");
    await settle();

    expect(renderer.setAppearance).toHaveBeenCalledWith("dark");
  });

  test("setAppearance while the renderer still loads renders the survey in the new appearance", async () => {
    const page = await openPage({ workspace: workspaceWith() });
    await page.setup();
    await page.formbricks.track("checkout");
    await settle();

    page.formbricks.setAppearance("dark");
    await settle();
    const renderer = createFakeRenderer();
    window.formbricksSurveys = renderer;
    document.querySelector('script[src*="surveys.umd.cjs"]')?.dispatchEvent(new Event("load"));
    await settle();

    expect(lastRender(renderer)).toMatchObject({ appearance: "dark" });
  });

  test("logout takes the open survey off the page", async () => {
    const renderer = createFakeRenderer();
    window.formbricksSurveys = renderer;
    const page = await openPage({ workspace: workspaceWith() });
    await page.setup();
    await page.formbricks.track("checkout");
    await settle();
    expect(document.getElementById("formbricks-modal-container")).not.toBeNull();

    await page.formbricks.logout();
    await settle();

    expect(document.getElementById("formbricks-modal-container")).toBeNull();
  });

  test("Embedded Data reaches the survey; clearEmbeddedData(undefined) clears nothing", async () => {
    const renderer = createFakeRenderer();
    window.formbricksSurveys = renderer;
    const page = await openPage({ workspace: workspaceWith() });
    await page.setup();

    page.formbricks.setEmbeddedData({ plan: "pro", seats: 3 });
    page.formbricks.clearEmbeddedData(undefined as unknown as string);
    await page.formbricks.track("checkout", { hiddenFields: { seats: 5 } });
    await settle();

    expect(lastRender(renderer).hiddenFieldsRecord).toEqual({ plan: "pro", seats: 5 });
  });
});
