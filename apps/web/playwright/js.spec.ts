import { createId } from "@paralleldrive/cuid2";
import { type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { PUBLIC_API_SURVEY_NAME_PLACEHOLDER } from "@formbricks/types/js-constants";
import { test } from "./lib/fixtures";
import { gotoSurveyTemplates } from "./lib/utils";
import { clickUntilVisible } from "./utils/click-until";
import { useSelectedTemplate } from "./utils/helper";
import { showSurveyOnHostPage } from "./utils/js-fixtures";
import { i18nValue } from "./utils/kitchen-sink";
import { SAME_ORIGIN_HEADERS } from "./utils/same-origin";
import {
  SDK_SCRIPTS,
  type SdkHostPage,
  collectCspViolations,
  configuredAppUrl,
  expectNoCspViolations,
  serveSdkHostPage,
} from "./utils/sdk-host-page";
import { type TLegacyQuestions, seedPublishedSurvey } from "./utils/seed";

type TFormbricksEvent = { event: string; surveyId: string; responseId?: string; finished?: boolean };

const readFormbricksEvents = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { formbricksEvents?: TFormbricksEvent[] }).formbricksEvents ?? []
  );

const ROLE_QUESTION = "What is your role?";
const BENEFIT_QUESTION = "What is the main benefit you receive?";

for (const sdkScript of SDK_SCRIPTS) {
  test.describe(`JS Package Test (${sdkScript.name}, ${sdkScript.path})`, async () => {
    let hostPage: SdkHostPage;
    let workspaceId: string;

    test.beforeAll(async () => {
      hostPage = await serveSdkHostPage({
        appUrl: configuredAppUrl(),
        getWorkspaceId: () => workspaceId || "",
        scriptPath: sdkScript.path,
      });
    });

    test.afterAll(async () => {
      await hostPage.close();
    });

    test("an app survey shows on the host page, stores its display and response, and reaches formbricks.on subscribers", async ({
      page,
      users,
    }) => {
      const cspConsoleMessages = await collectCspViolations(page);
      const user = await users.create({ skipSurveySeed: true });
      workspaceId = user.workspaceId ?? "";
      if (!workspaceId) throw new Error("users.create() did not return a workspaceId");

      // Two cards, so the journey has a partial and a finishing submission.
      const roleQuestionId = createId();
      const benefitQuestionId = createId();
      const survey = await seedPublishedSurvey({
        workspaceId,
        userId: user.id,
        type: "app",
        elements: [
          {
            id: roleQuestionId,
            type: "multipleChoiceSingle",
            headline: i18nValue(ROLE_QUESTION),
            required: true,
            choices: [
              { id: createId(), label: i18nValue("Founder") },
              { id: createId(), label: i18nValue("Engineer") },
            ],
          },
          {
            id: benefitQuestionId,
            type: "openText",
            headline: i18nValue(BENEFIT_QUESTION),
            required: true,
            inputType: "text",
            charLimit: { enabled: false },
          },
        ] as unknown as TLegacyQuestions,
      });
      const { id: surveyId, actionKey } = survey;
      if (!actionKey) throw new Error("seedPublishedSurvey did not return an action key");

      const widget = page.locator("#formbricks-modal-container");
      const isClientPost =
        (path: string) => (response: { url: () => string; request: () => { method: () => string } }) =>
          new RegExp(`/api/v[12]/client/[^/]+/${path}$`).test(response.url()) &&
          response.request().method() === "POST";
      const displayPosted = page.waitForResponse(isClientPost("displays"));
      const responsePosted = page.waitForResponse(isClientPost("responses"));

      await test.step("the code action shows the survey, which records its display", async () => {
        await showSurveyOnHostPage(page, hostPage.url, actionKey);
        await expect(widget.getByText(ROLE_QUESTION)).toBeVisible();
        expect((await displayPosted).ok()).toBe(true);
      });

      // The widget reads the survey from the public client API, which substitutes a placeholder for
      // every survey name so names are not exposed over an unauthenticated endpoint. This is the only
      // place the real API, the widget and the dialog are wired together, so it is the only place that
      // can catch the placeholder leaking into what a screen reader announces: the dialog falls back
      // to its generic name instead, and the survey's one h1 carries that same name (ENG-2799). The
      // placeholder is matched through the shared constant, not a literal, so a change to its text
      // cannot turn this into a matcher that finds nothing and passes vacuously.
      await test.step("the dialog is named without the survey-name placeholder", async () => {
        const dialog = widget.getByRole("dialog");
        await expect(dialog).toHaveAttribute("aria-label", "Survey Dialog");
        await expect(dialog.getByRole("heading", { level: 1 })).toHaveText("Survey Dialog");
        await expect(widget.getByText(PUBLIC_API_SURVEY_NAME_PLACEHOLDER)).toHaveCount(0);
        await expect(widget.getByRole("link", { name: "Powered by Formbricks" })).toBeVisible();
      });

      await test.step("answer both cards", async () => {
        await widget.locator("label").filter({ hasText: "Founder" }).click();
        await widget.getByRole("button", { name: "Next" }).click();
        expect((await responsePosted).ok()).toBe(true);
        await expect(widget.getByText(BENEFIT_QUESTION)).toBeVisible();
        await widget.getByRole("textbox").fill("Much higher response rates!");
        await widget.getByRole("button", { name: "Finish" }).click();
      });

      const stored = await test.step("the response is stored finished, linked to the display", async () => {
        await expect
          .poll(
            () =>
              prisma.response.findFirst({
                where: { surveyId },
                select: { finished: true, data: true },
              }),
            { message: "the finished response was not stored", timeout: 15000 }
          )
          .toEqual({
            finished: true,
            data: { [roleQuestionId]: "Founder", [benefitQuestionId]: "Much higher response rates!" },
          });
        const displays = await prisma.display.findMany({
          where: { surveyId },
          select: { id: true, response: { select: { id: true } } },
        });
        expect(displays).toHaveLength(1);
        if (!displays[0].response) throw new Error("The stored response is not linked to the display");
        return displays[0].response;
      });

      // The `responseId` on the events is the PERSISTED id (ENG-1846). This is the only level that
      // can prove it: the id is minted by the server, so `onResponseCreated`/`onFinished` can only
      // carry it by firing from the response queue's creation ack — and the renderer that passes it
      // lives in a .tsx, which the repo does not unit-test. Asserted against the stored row rather
      // than for self-consistency, so a client-minted or dropped id fails here (ENG-1814: the
      // formbricks.on() surface, registered before setup(), is what captured them).
      await test.step("formbricks.on subscribers get the journey with the persisted responseId", async () => {
        // The last lifecycle event fires only once the ending card auto-closes the modal.
        await expect
          .poll(async () => (await readFormbricksEvents(page)).map(({ event }) => event), { timeout: 15000 })
          .toEqual([
            "formbricks_survey_shown",
            "formbricks_response_submitted",
            "formbricks_response_submitted",
            "formbricks_survey_closed",
          ]);
        const events = await readFormbricksEvents(page);
        expect(events.map((event) => event.finished)).toEqual([undefined, false, true, undefined]);
        for (const event of events) expect(event.surveyId).toBe(surveyId);
        expect(events[1].responseId).toBe(stored.id);
        expect(events[2].responseId).toBe(stored.id);
      });

      // A customer reported CSP breaking the widget on their site after QA had passed it: survey-ui
      // rendered raw `style="..."` attributes, which a nonce-based style-src blocks. Asserted after the
      // survey was shown, answered and closed, so every card and the ending are covered.
      await test.step("the SDK journey raises no violation under the host page's CSP", async () => {
        await expectNoCspViolations(page, cspConsoleMessages);
      });
    });

    // ENG-3552: workspace and survey custom CSS, saved through the same v3 endpoints the editors use, so
    // the processor, storage and cache invalidation are the real ones. Both style the same hook so one
    // assertion proves both arrive and that survey CSS outranks workspace CSS (M2.03).
    test("workspace and survey custom CSS reach the SDK compiled and style the app survey", async ({
      page,
      users,
    }) => {
      const cspConsoleMessages = await collectCspViolations(page);
      const user = await users.create({ skipSurveySeed: true });
      workspaceId = user.workspaceId ?? "";
      if (!workspaceId) throw new Error("users.create() did not return a workspaceId");
      // Survey CSS is delivered only while the survey uses custom styling (ENG-3723). The v3 survey API
      // has no styling field, so the seed sets it.
      const survey = await seedPublishedSurvey({
        workspaceId,
        userId: user.id,
        type: "app",
        data: { styling: { overwriteThemeStyling: true } },
      });
      if (!survey.actionKey) throw new Error("seedPublishedSurvey did not return an action key");
      await user.login();

      await test.step("save workspace and survey custom CSS through API v3", async () => {
        const workspaceCss = await page.request.patch(`/api/v3/workspaces/${workspaceId}/custom-css`, {
          headers: SAME_ORIGIN_HEADERS,
          data: {
            customCss: {
              light: '[data-fb-part="headline"] { letter-spacing: 3px; color: rgb(10, 20, 30); }',
              dark: null,
            },
          },
        });
        expect(workspaceCss.ok(), await workspaceCss.text()).toBe(true);

        const surveyCss = await page.request.patch(`/api/v3/surveys/${survey.id}`, {
          headers: SAME_ORIGIN_HEADERS,
          data: { customCss: { light: '[data-fb-part="headline"] { color: rgb(40, 50, 60); }', dark: null } },
        });
        expect(surveyCss.ok(), await surveyCss.text()).toBe(true);
      });

      // The old JS Core reads both CSS kinds from `/environment`. The web shell reads the workspace CSS
      // from the Targeting list and the survey CSS from the survey it fetches to show (ADR 0101).
      const isWebShell = sdkScript.path === "/js/sdk/web.umd.cjs";
      const stateResponse = page.waitForResponse((response) =>
        new RegExp(`/api/v[12]/client/[^/]+/${isWebShell ? "targeting" : "environment"}`).test(response.url())
      );
      const fetchedSurveyResponse = isWebShell
        ? page.waitForResponse((response) => response.url().endsWith(`/surveys/${survey.id}`))
        : undefined;
      await showSurveyOnHostPage(page, hostPage.url, survey.actionKey);

      await test.step("the SDK receives compiled custom CSS only, workspace CSS once", async () => {
        type TSurveyCss = { id: string; customCss?: Record<string, string> };
        // The endpoint wraps the state in its own envelope: `{ data: { data: <state>, expiresAt } }`.
        const { data } = ((await (await stateResponse).json()) as { data: unknown }).data as {
          data: {
            workspace: { customCss?: Record<string, string> };
            project?: { customCss?: unknown };
            surveys: TSurveyCss[];
          };
        };
        const shownSurvey = fetchedSurveyResponse
          ? ((await (await fetchedSurveyResponse).json()) as { data: TSurveyCss }).data
          : data.surveys.find(({ id }) => id === survey.id);
        const surveyCustomCss = shownSurvey?.customCss;

        // Compiled `{ light?, dark? }` only — no source, no processor internals — and not repeated in the
        // legacy `project` alias.
        expect(Object.keys(data.workspace.customCss ?? {})).toEqual(["light"]);
        expect(data.workspace.customCss?.light).toContain("fb-workspace");
        expect(Object.keys(surveyCustomCss ?? {})).toEqual(["light"]);
        expect(surveyCustomCss?.light).toContain("fb-survey");
        expect(data.project?.customCss).toBeUndefined();
      });

      await test.step("workspace and survey custom CSS style the app survey", async () => {
        const headline = page.locator('#formbricks-modal-container [data-fb-part="headline"]').first();
        // Workspace CSS applies (letter-spacing), and survey CSS wins where both set a property (color).
        await expect(headline).toHaveCSS("letter-spacing", "3px");
        await expect(headline).toHaveCSS("color", "rgb(40, 50, 60)");
        // The custom CSS arrives in nonce'd <style> elements, so the host page's CSP stays satisfied.
        await expectNoCspViolations(page, cspConsoleMessages);
      });
    });

    test("a template becomes an app survey triggered by an action created in the editor", async ({
      page,
      users,
    }) => {
      const user = await users.create({ skipSurveySeed: true });
      await user.login();
      if (!user.workspaceId) throw new Error("users.create() did not return a workspaceId");
      await gotoSurveyTemplates(page, user.workspaceId);

      const surveyId = await test.step("create a survey from the PMF template", async () => {
        // The template list paints before it hydrates, and a click that lands first is dropped.
        await clickUntilVisible(
          page.getByRole("heading", { name: "Product market fit (Superhuman)" }),
          page.getByRole("button", { name: "Use this template" })
        );
        return useSelectedTemplate(page);
      });

      await test.step("make it an app survey with a new page-view action and recontact options", async () => {
        await page.getByRole("button", { name: "Settings", exact: true }).click();

        await page.locator("#howToSendCardTrigger").click();
        await page.locator("#howToSendCardOption-app").click();

        await page.locator("#whenToSendCardTrigger").click();
        await page.getByRole("button", { name: "Add action" }).click();
        await page.getByRole("button", { name: "Capture new action" }).click();
        await page.getByPlaceholder("E.g. Clicked download").fill("New Session");
        await page.getByText("Page view").click();
        await page.getByRole("button", { name: "Create action" }).click();

        await page.locator("#recontactOptionsCardTrigger").click();
        await page.locator('[data-testid="recontact-option-respondMultiple"]').click();
        await page.locator('[data-testid="cooldown-period-option-ignore"]').click();

        await page.getByRole("button", { name: "Save as draft", exact: true }).click();
        await expect(page.getByText("Changes saved.")).toBeVisible();
      });

      await test.step("the saved survey is an app survey triggered by the new action", async () => {
        const saved = await prisma.survey.findUniqueOrThrow({
          where: { id: surveyId },
          select: {
            type: true,
            displayOption: true,
            recontactDays: true,
            triggers: { select: { actionClass: { select: { name: true, type: true, noCodeConfig: true } } } },
          },
        });
        expect(saved).toMatchObject({ type: "app", displayOption: "respondMultiple", recontactDays: 0 });
        expect(saved.triggers).toEqual([
          {
            actionClass: {
              name: "New Session",
              type: "noCode",
              noCodeConfig: expect.objectContaining({ type: "pageView" }),
            },
          },
        ]);
      });
    });
  });
}
