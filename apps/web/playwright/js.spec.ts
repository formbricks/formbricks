import { createId } from "@paralleldrive/cuid2";
import { type Page, expect } from "@playwright/test";
import http from "http";
import type { AddressInfo } from "net";
import { prisma } from "@formbricks/database";
import { PUBLIC_API_SURVEY_NAME_PLACEHOLDER } from "@formbricks/types/js-constants";
import { test } from "./lib/fixtures";
import { gotoSurveyTemplates } from "./lib/utils";
import { seedAppSurvey } from "./utils/app-survey";
import { clickUntilVisible } from "./utils/click-until";
import { useSelectedTemplate } from "./utils/helper";
import { i18nValue } from "./utils/kitchen-sink";
import { SAME_ORIGIN_HEADERS } from "./utils/same-origin";
import {
  SDK_SCRIPTS,
  type SdkHostPage,
  ageDisplays,
  collectCspViolations,
  configuredAppUrl,
  expectDisplaySaved,
  expectNoCspViolations,
  serveSdkHostPage,
  showSurveyOnHostPage,
  trackAction,
} from "./utils/sdk-host-page";
import { OPEN_TEXT_PRESET_HEADLINE, type TLegacyQuestions, seedPublishedSurvey } from "./utils/seed";
import { openSeededSurveyInEditor } from "./utils/seeded-editor";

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

// ADR 0101: the two endpoints SDK Core reads on a 6.3+ server, against a running server.
test.describe("Client API: the Targeting list and one app survey by id (ENG-7903)", () => {
  const SDK_PAYLOAD_CACHE_CONTROL =
    "public, s-maxage=60, max-age=60, stale-while-revalidate=60, stale-if-error=60";
  const LIVE_APP_SURVEYS = 251;
  const CONTENT_FIELDS = [
    "welcomeCard",
    "blocks",
    "questions",
    "endings",
    "hiddenFields",
    "variables",
    "embeddedFields",
    "styling",
    "resolvedStyling",
    "customCss",
    "brandKitCustomCss",
    "overlayAppearance",
    "name",
  ];
  type TStateBody = {
    data: { data: { surveys: Record<string, unknown>[] }; expiresAt: string; serverTime: string };
  };

  test("the Targeting list holds the 250 newest live app surveys without content; /environment keeps 30", async ({
    users,
    request,
  }) => {
    const user = await users.create({ skipSurveySeed: true });
    const workspaceId = user.workspaceId;
    if (!workspaceId) throw new Error("users.create() did not return a workspaceId");

    const base = Date.UTC(2026, 0, 1);
    const liveIds = Array.from({ length: LIVE_APP_SURVEYS }, () => createId());
    const survey = (id: string, minute: number, fields: Record<string, unknown> = {}) => ({
      id,
      name: `Targeting e2e ${minute}`,
      type: "app" as const,
      status: "inProgress" as const,
      createdAt: new Date(base + minute * 60_000),
      welcomeCard: {
        enabled: true,
        headline: { default: "Welcome" },
        timeToFinish: false,
        showResponseCount: false,
      },
      blocks: [{ id: createId(), name: "Block 1", elements: [] }],
      displayOption: "displayOnce" as const,
      workspaceId,
      createdBy: user.id,
      ownerId: user.id,
      visibility: "workspace" as const,
      ownershipInitialized: true,
      ...fields,
    });
    await prisma.survey.createMany({
      data: [
        ...liveIds.map((id, index) => survey(id, index)),
        // Never listed: newer than every live one, but a link survey and a draft.
        survey(createId(), LIVE_APP_SURVEYS + 1, { type: "link" }),
        survey(createId(), LIVE_APP_SURVEYS + 2, { status: "draft" }),
      ],
    });
    const newestFirst = [...liveIds].reverse();

    const response = await request.get(`/api/v2/client/${workspaceId}/targeting?sdk=web-shell&core=0.0.1`);
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toBe(SDK_PAYLOAD_CACHE_CONTROL);

    const body = (await response.json()) as TStateBody;
    expect(new Date(body.data.expiresAt).getTime() - new Date(body.data.serverTime).getTime()).toBe(
      60 * 60 * 1000
    );
    const surveys = body.data.data.surveys;
    expect(surveys.map((entry) => entry.id)).toEqual(newestFirst.slice(0, 250));
    for (const entry of surveys) {
      for (const field of CONTENT_FIELDS) expect(entry).not.toHaveProperty(field);
    }

    const environment = await request.get(
      `/api/v2/client/${workspaceId}/environment?sdk=web-shell&core=0.0.1`
    );
    expect(environment.status()).toBe(200);
    const environmentBody = (await environment.json()) as TStateBody;
    expect(environmentBody.data.data.surveys.map((entry) => entry.id)).toEqual(newestFirst.slice(0, 30));
    expect(environmentBody.data.data.surveys[0]).toHaveProperty("blocks");
  });

  test("the Targeting list is a 404 for an unknown workspace", async ({ request }) => {
    const response = await request.get(`/api/v2/client/${createId()}/targeting`);

    expect(response.status()).toBe(404);
  });

  test("one app survey by id is the environment's survey, and no other survey is served", async ({
    users,
    request,
  }) => {
    const user = await users.create({ skipSurveySeed: true });
    const other = await users.create({ skipSurveySeed: true });
    const workspaceId = user.workspaceId;
    if (!workspaceId || !other.workspaceId) throw new Error("users.create() did not return a workspaceId");

    const seed = (fields: Partial<Parameters<typeof seedPublishedSurvey>[0]> = {}) =>
      seedPublishedSurvey({ workspaceId, userId: user.id, type: "app", ...fields });
    const live = await seed();
    const notServed = {
      "a link survey": await seed({ type: "link" }),
      "a draft": await seed({ status: "draft" }),
      "a completed survey": await seed({ status: "completed" }),
      "an archived survey": await seed({ status: "completed", data: { archivedAt: new Date() } }),
      "a survey of another workspace": await seedPublishedSurvey({
        workspaceId: other.workspaceId,
        userId: other.id,
        type: "app",
      }),
    };

    await test.step("returns the survey object the environment response holds for it", async () => {
      const environment = await request.get(
        `/api/v2/client/${workspaceId}/environment?sdk=web-shell&core=0.0.1`
      );
      expect(environment.ok()).toBe(true);
      const { data: state } = (await environment.json()) as {
        data: { data: { surveys: { id: string }[] } };
      };
      const fromEnvironment = state.data.surveys.find((entry) => entry.id === live.id);
      expect(fromEnvironment).toBeDefined();

      const response = await request.get(`/api/v2/client/${workspaceId}/surveys/${live.id}`);

      expect(response.status()).toBe(200);
      expect(response.headers()["cache-control"]).toBe(SDK_PAYLOAD_CACHE_CONTROL);
      // Plus its kit's CSS, which `/environment` leaves to the workspace CSS: the default kit has none.
      expect((await response.json()).data).toEqual({ ...fromEnvironment, brandKitCustomCss: null });
    });

    for (const [name, survey] of Object.entries(notServed)) {
      await test.step(`answers 404 for ${name}`, async () => {
        const response = await request.get(`/api/v2/client/${workspaceId}/surveys/${survey.id}`);
        expect(response.status()).toBe(404);
      });
    }
  });
});

// ADR 0101: SDK Core decides from the Targeting list (up to 250 surveys) and fetches a survey only when it
// shows it, so a live app survey older than the 30 newest that `/environment` carries can still show. The
// old JS Core still reads `/environment`, so only the web shell is tested here.
test.describe("Web shell: a live app survey older than the 30 newest (ENG-7907)", () => {
  const LIVE_APP_SURVEYS = 40;
  let hostPage: SdkHostPage;
  let workspaceId = "";

  test.beforeAll(async () => {
    hostPage = await serveSdkHostPage({
      appUrl: configuredAppUrl(),
      getWorkspaceId: () => workspaceId,
      scriptPath: "/js/sdk/web.umd.cjs",
    });
  });

  test.afterAll(async () => {
    await hostPage.close();
  });

  test("the oldest of 40 live app surveys shows when its trigger fires", async ({ page, users, request }) => {
    const user = await users.create({ skipSurveySeed: true });
    workspaceId = user.workspaceId ?? "";
    if (!workspaceId) throw new Error("users.create() did not return a workspaceId");

    const now = Date.now();
    const seedAt = (minutesAgo: number) =>
      seedPublishedSurvey({
        workspaceId,
        userId: user.id,
        type: "app",
        data: { createdAt: new Date(now - minutesAgo * 60_000) },
      });
    const oldest = await seedAt(LIVE_APP_SURVEYS);
    await Promise.all(Array.from({ length: LIVE_APP_SURVEYS - 1 }, (_, index) => seedAt(index)));
    const { actionKey } = oldest;
    if (!actionKey) throw new Error("seedPublishedSurvey did not return an action key");

    await test.step("/environment carries only the 30 newest, so the oldest is outside its cap", async () => {
      const environment = await request.get(
        `/api/v2/client/${workspaceId}/environment?sdk=web-shell&core=0.0.1`
      );
      expect(environment.status()).toBe(200);
      const { data } = (await environment.json()) as { data: { data: { surveys: { id: string }[] } } };
      const ids = data.data.surveys.map(({ id }) => id);
      expect(ids).toHaveLength(30);
      expect(ids).not.toContain(oldest.id);
    });

    const widget = page.locator("#formbricks-modal-container");
    const targetingList = page.waitForResponse((response) =>
      response.url().includes(`/api/v2/client/${workspaceId}/targeting`)
    );
    const surveyFetched = page.waitForResponse((response) =>
      response.url().endsWith(`/api/v2/client/${workspaceId}/surveys/${oldest.id}`)
    );

    await test.step("the Targeting list carries all 40, the oldest included", async () => {
      await showSurveyOnHostPage(page, hostPage.url, actionKey);
      const { data } = (await (await targetingList).json()) as {
        data: { data: { surveys: { id: string }[] } };
      };
      const ids = data.data.surveys.map(({ id }) => id);
      expect(ids).toHaveLength(LIVE_APP_SURVEYS);
      expect(ids.at(-1)).toBe(oldest.id);
    });

    await test.step("its trigger fetches the oldest survey, which shows and records its display", async () => {
      expect((await surveyFetched).status()).toBe(200);
      await expect(widget.getByText(OPEN_TEXT_PRESET_HEADLINE)).toBeVisible();
      await expect
        .poll(() => prisma.display.count({ where: { surveyId: oldest.id } }), { timeout: 15000 })
        .toBe(1);
    });
  });
});

// ADR 0126. Only SDK Core follows the days: the old JS Core shows such a survey once.
test.describe("Web shell: a survey shown at intervals until they respond", () => {
  const CONTROL_HEADLINE = "How was the checkout?";
  let hostPage: SdkHostPage;
  let workspaceId = "";

  test.beforeAll(async () => {
    hostPage = await serveSdkHostPage({
      appUrl: configuredAppUrl(),
      getWorkspaceId: () => workspaceId,
      scriptPath: "/js/sdk/web.umd.cjs",
    });
  });

  test.afterAll(async () => {
    await hostPage.close();
  });

  test("shows again after the days set in the editor, and never after a response", async ({
    page,
    users,
  }) => {
    const user = await users.create({ skipSurveySeed: true });
    workspaceId = user.workspaceId ?? "";
    if (!workspaceId) throw new Error("users.create() did not return a workspaceId");

    const survey = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      type: "app",
      data: { displayOption: "displayMultiple" },
    });
    // Shows on every trigger, so seeing it proves the SDK had finished deciding about the other one.
    const control = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      type: "app",
      elements: [
        {
          id: "checkout",
          type: "openText",
          headline: i18nValue(CONTROL_HEADLINE),
          required: false,
          inputType: "text",
          charLimit: { enabled: false },
        },
      ] as unknown as TLegacyQuestions,
    });
    if (!survey.actionKey || !control.actionKey) throw new Error("A seeded survey has no action key");
    const { id: surveyId, actionKey } = survey;
    const controlKey = control.actionKey;

    await test.step("pick the option in the editor: it starts at 30 days and survives a reload", async () => {
      await user.login();
      const cardTrigger = page.locator("#recontactOptionsCardTrigger");
      const option = page.getByTestId("recontact-option-displayAtIntervals");
      const days = page.getByRole("spinbutton", { name: "Show again after" });
      const openSettings = async () => {
        await openSeededSurveyInEditor(page, { workspaceId, surveyId });
        await page.getByRole("button", { name: "Settings", exact: true }).click();
      };

      await openSettings();
      await clickUntilVisible(cardTrigger, option);
      await option.click();
      await expect(days).toHaveValue("30");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Changes saved.")).toBeVisible();

      await openSettings();
      await expect(cardTrigger).toContainText("Every 30 days until they respond");
      await clickUntilVisible(cardTrigger, option);
      await expect(option.getByRole("radio")).toBeChecked();
      await expect(days).toHaveValue("30");
      expect(
        await prisma.survey.findUniqueOrThrow({
          where: { id: surveyId },
          select: { displayOption: true, displayIntervalDays: true },
        })
      ).toEqual({ displayOption: "displayOnce", displayIntervalDays: 30 });
    });

    const widget = page.locator("#formbricks-modal-container");
    const question = widget.getByText(OPEN_TEXT_PRESET_HEADLINE);
    const visit = () => showSurveyOnHostPage(page, hostPage.url, actionKey);
    const expectDisplays = (count: number) =>
      expect
        .poll(() => prisma.display.count({ where: { surveyId } }), {
          message: `the survey should have ${count.toString()} stored displays`,
          timeout: 15000,
        })
        .toBe(count);
    const expectHidden = async () => {
      await page.evaluate(trackAction, controlKey);
      await expect(widget.getByText(CONTROL_HEADLINE)).toBeVisible();
      await expect(question).toHaveCount(0);
      await expectDisplaySaved(page, control.id);
    };

    await test.step("the visitor sees the survey", async () => {
      await visit();
      await expect(question).toBeVisible();
      await expectDisplays(1);
    });

    await test.step("they come back and don't see it", async () => {
      await visit();
      await expectHidden();
      await expectDisplays(1);
    });

    await test.step("31 days later they see it again, and respond", async () => {
      expect(await ageDisplays(page, surveyId, 31)).toBe(1);
      await visit();
      await expect(question).toBeVisible();
      await expectDisplays(2);
      await widget.getByRole("textbox").fill("Ship it");
      await widget.getByRole("button", { name: "Finish" }).click();
      await expect
        .poll(() => prisma.response.count({ where: { surveyId, finished: true } }), { timeout: 15000 })
        .toBe(1);
    });

    await test.step("after the response they never see it again, however much later", async () => {
      expect(await ageDisplays(page, surveyId, 400)).toBe(2);
      await visit();
      await expectHidden();
      await expectDisplays(2);
    });
  });
});

// The workspace is injected with `addInitScript`, so the same page can be served at any path and
// a test can walk through several pages of one visit in one tab.
const buildVisitHostPage = (appUrl: string): string => `<!doctype html>
<html>
  <head>
    <script type="text/javascript">
      !(function () {
        var t = document.createElement("script");
        (t.type = "text/javascript"), (t.async = !0), (t.src = "${appUrl}/js/formbricks.umd.cjs");
        t.onload = function () {
          window.formbricks.setup({ workspaceId: window.__workspaceId, appUrl: "${appUrl}" });
        };
        var e = document.getElementsByTagName("script")[0];
        e.parentNode.insertBefore(t, e);
      })();
    </script>
  </head>
  <body style="background-color: #fff">
    <p>A page of a site that runs the Formbricks SDK</p>
  </body>
</html>`;

/** Serves {@link buildVisitHostPage} at every path, on a free port, loading the SDK from `appUrl`. */
const serveVisitHostPage = async (appUrl: string): Promise<{ server: http.Server; hostUrl: string }> => {
  const page = buildVisitHostPage(appUrl);
  const server = http.createServer((_, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(page);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  return { server, hostUrl: `http://localhost:${(server.address() as AddressInfo).port.toString()}` };
};

test.describe("The visit: show conditions and attribution (ENG-3926, ENG-7430)", () => {
  let server: http.Server;
  let hostUrl: string;

  test.beforeAll(async () => {
    ({ server, hostUrl } = await serveVisitHostPage(configuredAppUrl()));
  });

  test.afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  test("a survey waits for its show conditions, then saves the visit on the response", async ({
    page,
    users,
  }) => {
    const seeded = await seedAppSurvey(users, {
      showConditions: {
        id: "e2erule",
        connector: "and",
        conditions: [
          {
            id: "e2epages",
            leftOperand: { type: "visit", value: "pagesViewed" },
            operator: "isGreaterThanOrEqual",
            rightOperand: { type: "static", value: 2 },
          },
        ],
      },
    });
    await page.addInitScript((workspaceId) => {
      (window as unknown as { __workspaceId: string }).__workspaceId = workspaceId;
    }, seeded.workspaceId);
    const widget = page.locator("#formbricks-modal-container");

    await test.step("on the first page the trigger fires, and the debug panel says why nothing shows", async () => {
      await page.goto(`${hostUrl}/plans?formbricksDebug=true`);
      await page.waitForFunction(
        () => Boolean((window as unknown as { formbricks?: unknown }).formbricks),
        null,
        {
          timeout: 120000,
        }
      );
      await page.evaluate(trackAction, seeded.actionKey);

      // The panel is a separate bundle the SDK loads only with the flag; it renders into an open
      // shadow root, which Playwright locators pierce.
      await expect(page.getByText("Not shown: show conditions not met")).toBeVisible();
      await expect(page.getByText("✗ Pages viewed ≥ 2 — read: 1")).toBeVisible();
      await expect(widget).toHaveCount(0);
    });

    await test.step("on the second page of the same visit, the trigger shows the survey", async () => {
      // No flag in this URL: debug mode stays on for the tab, so the panel explains this page too.
      await page.goto(`${hostUrl}/plans/compare`);
      await page.waitForFunction(
        () => Boolean((window as unknown as { formbricks?: unknown }).formbricks),
        null,
        {
          timeout: 120000,
        }
      );
      await page.evaluate(trackAction, seeded.actionKey);

      await expect(widget.getByRole("dialog")).toBeVisible();
      await expect(page.getByText("Show conditions met")).toBeVisible();
    });

    await test.step("the response records the visit as it was when the survey showed", async () => {
      await widget.getByRole("textbox").fill("Comparing plans");
      await widget.getByRole("button", { name: "Finish" }).click();

      await expect
        .poll(
          async () =>
            (
              await prisma.response.findFirst({
                where: { surveyId: seeded.surveyId },
                select: { meta: true },
              })
            )?.meta,
          { timeout: 15000 }
        )
        .toMatchObject({
          visitPagesViewed: 2,
          visitUniquePagesViewed: 2,
          visitUrls: "/plans · /plans/compare",
          visitTimeOnSite: expect.any(Number),
        });
      // Neither page carried a campaign, so none is invented (ENG-7430).
      const { meta } = await prisma.response.findFirstOrThrow({
        where: { surveyId: seeded.surveyId },
        select: { meta: true },
      });
      for (const key of ["utmSource", "utmMedium", "utmCampaign", "utmTerm", "utmContent"]) {
        expect(meta).not.toHaveProperty(key);
      }
    });
  });

  // `window.formbricks` exists before `setup()` has run, and setup is what records the page into the
  // visit and patches `history.pushState`. Leaving the page earlier would leave it out of the visit, so
  // wait for the patch, which setup adds after recording the page.
  const waitForSetup = (page: Page) =>
    page.waitForFunction(
      () =>
        Boolean((window as unknown as { formbricks?: unknown }).formbricks) &&
        !String(window.history.pushState).includes("[native code]"),
      null,
      { timeout: 120000 }
    );

  const answerAndReadMeta = async (page: Page, surveyId: string) => {
    const widget = page.locator("#formbricks-modal-container");
    await expect(widget.getByRole("dialog")).toBeVisible();
    await widget.getByRole("textbox").fill("Comparing plans");
    await widget.getByRole("button", { name: "Finish" }).click();

    let meta: unknown;
    await expect
      .poll(
        async () => {
          meta = (await prisma.response.findFirst({ where: { surveyId }, select: { meta: true } }))?.meta;
          return meta;
        },
        { timeout: 15000 }
      )
      .toBeTruthy();
    return meta as Record<string, unknown>;
  };

  test("a survey two pages after landing records the landing UTMs and the page it shows on", async ({
    page,
    users,
  }) => {
    const seeded = await seedAppSurvey(users);
    await page.addInitScript((workspaceId) => {
      (window as unknown as { __workspaceId: string }).__workspaceId = workspaceId;
    }, seeded.workspaceId);

    await test.step("land with a campaign, then load another page in full", async () => {
      await page.goto(`${hostUrl}/?utm_source=newsletter&utm_campaign=oe2027&utm_medium=`);
      await waitForSetup(page);
      await page.goto(`${hostUrl}/plans?ref=nav`);
      await waitForSetup(page);
    });

    await test.step("navigate inside the single-page app, then trigger the survey", async () => {
      await page.evaluate(() => window.history.pushState({}, "", "/plans/compare?tab=price"));
      await page.evaluate(trackAction, seeded.actionKey);
    });

    await test.step("the response has the landing campaign and the current page's address", async () => {
      const meta = await answerAndReadMeta(page, seeded.surveyId);

      expect(meta).toMatchObject({
        utmSource: "newsletter",
        utmCampaign: "oe2027",
        url: `${hostUrl}/plans/compare?tab=price`,
        pagePath: "/plans/compare",
        visitUrls: "/ · /plans · /plans/compare",
      });
      // `utm_medium=` carried no value, and the visit never had a term or content.
      for (const key of ["utmMedium", "utmTerm", "utmContent"]) expect(meta).not.toHaveProperty(key);
    });
  });
});
