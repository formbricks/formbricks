import { createId } from "@paralleldrive/cuid2";
import { type Page, expect } from "@playwright/test";
import http from "http";
import type { AddressInfo } from "net";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { seedAppSurvey } from "./utils/app-survey";
import { showSurveyOnHostPage, trackAction } from "./utils/js-fixtures";
import { type SdkHostPage, configuredAppUrl, serveSdkHostPage } from "./utils/sdk-host-page";
import { OPEN_TEXT_PRESET_HEADLINE, seedPublishedSurvey } from "./utils/seed";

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
