import { expect } from "@playwright/test";
import { createClient } from "redis";
import { createCacheKey } from "@formbricks/cache";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { seedAppSurvey } from "./utils/app-survey";
import { clickUntilVisible } from "./utils/click-until";
import { hasCreativesLicense } from "./utils/license";
import { SAME_ORIGIN_HEADERS } from "./utils/same-origin";
import {
  type SdkHostPage,
  collectCspViolations,
  configuredAppUrl,
  expectNoCspViolations,
  serveSdkHostPage,
} from "./utils/sdk-host-page";

/**
 * The Creatives journey (ENG-4007): the only place the server's delivery payload, the SDK's creative
 * renderer, the survey renderer it opens, attribution and counting meet. A feedback button published
 * through API v3 shows on the JS SDK host page, opens its survey, the response records the creative,
 * and the Impression and the Click are counted.
 *
 * Counting is asserted on the Redis counters the events request increments. The minutely
 * `creative-stats.flush` job that copies them to Postgres, and the stats operation that reads them, are
 * covered by `stats-flush.integration.test.ts`; waiting for a flush here cost up to a
 * minute of this journey.
 *
 * The instance's Enterprise license must include Creatives (ENG-6602); the journey checks that first,
 * instead of failing on a button that never renders.
 */

/**
 * Sums a creative's Impressions and Clicks over its per-device counters (`modules/ee/creatives/lib/counters.ts`)
 * for today and yesterday (UTC), so a run that crosses midnight still finds them.
 */
const readCreativeCounters = async (creativeId: string) => {
  const client = createClient({ url: process.env.REDIS_URL });
  await client.connect();
  try {
    const totals = { impressions: 0, clicks: 0 };
    const now = Date.now();
    for (const at of [now - 86_400_000, now]) {
      const day = new Date(at).toISOString().slice(0, 10);
      const fields = await client.hGetAll(createCacheKey.creativeStats.devices(day, creativeId));
      for (const [field, value] of Object.entries(fields)) {
        if (field.startsWith("impressions:")) totals.impressions += Number(value);
        if (field.startsWith("clicks:")) totals.clicks += Number(value);
      }
    }
    return totals;
  } finally {
    await client.quit();
  }
};

const CREATIVE_NAME = "Site feedback tab";
const BUTTON_LABEL = "Share feedback";

test.describe("Creatives", () => {
  let hostPage: SdkHostPage;
  let workspaceId = "";

  test.beforeAll(async () => {
    hostPage = await serveSdkHostPage({
      appUrl: configuredAppUrl(),
      getWorkspaceId: () => workspaceId,
    });
  });

  test.afterAll(async () => {
    await hostPage.close();
  });

  test("a published feedback button opens its survey, attributes the response and is counted", async ({
    page,
    users,
  }) => {
    const seeded = await seedAppSurvey(users);
    workspaceId = seeded.workspaceId;
    await seeded.user.login();

    const licensed = await test.step("the instance's license includes Creatives", () =>
      hasCreativesLicense(page.request, workspaceId));
    expect(
      licensed,
      "the instance's Enterprise license must include Creatives (403 creatives_not_entitled)"
    ).toBe(true);

    await test.step("select a creative type with the keyboard", async () => {
      await page.goto(`/workspaces/${workspaceId}/creatives`);
      const dialog = page.getByRole("dialog", { name: "New creative" });
      await clickUntilVisible(page.getByRole("button", { name: "New creative" }), dialog);
      const typeGroup = dialog.getByRole("radiogroup", { name: "Type" });
      const feedbackButton = typeGroup.getByRole("radio", { name: /^Feedback button/ });
      const banner = typeGroup.getByRole("radio", { name: /^Banner/ });

      await feedbackButton.press("ArrowRight");
      await expect(banner).toBeChecked();
      await expect(banner).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(dialog.getByRole("button", { name: "Continue" })).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(banner).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(feedbackButton).toBeChecked();
      await expect(feedbackButton).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    });

    const creativeId = await test.step("publish a feedback button through API v3", async () => {
      // A survey Destination must be visible to the whole workspace with no visibility change pending;
      // a survey inserted through Prisma is pending until the AuthZed outbox worker projects it.
      await expect
        .poll(
          async () =>
            (
              await prisma.survey.findUniqueOrThrow({
                where: { id: seeded.surveyId },
                select: { visibilityPending: true },
              })
            ).visibilityPending,
          { message: "the seeded survey's visibility was never projected", timeout: 30_000 }
        )
        .toBe(false);

      const response = await page.request.post("/api/v3/creatives", {
        headers: SAME_ORIGIN_HEADERS,
        data: {
          workspaceId,
          name: CREATIVE_NAME,
          type: "feedbackButton",
          status: "inProgress",
          content: { label: { "en-US": BUTTON_LABEL }, icon: "messageSquare" },
          destination: { type: "survey", surveyId: seeded.surveyId },
        },
      });
      expect(response.status(), await response.text()).toBe(201);
      const { data } = (await response.json()) as { data: { id: string; displayStatus: string } };
      expect(data.displayStatus).toBe("active");
      return data.id;
    });

    await test.step("select and restore the button icon with the keyboard", async () => {
      await page.goto(`/workspaces/${workspaceId}/creatives/${creativeId}/edit`);
      const iconGroup = page.getByRole("radiogroup", { name: /^Icon/ });
      const message = iconGroup.getByRole("radio", { name: "Message", exact: true });
      const chatBubble = iconGroup.getByRole("radio", { name: "Chat bubble", exact: true });
      await expect(message).toBeChecked();
      await message.press("ArrowDown");
      await expect(chatBubble).toBeChecked();
      await expect(chatBubble).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(iconGroup.locator(":focus")).toHaveCount(0);
      await page.keyboard.press("Shift+Tab");
      await expect(chatBubble).toBeFocused();
      await page.keyboard.press("ArrowUp");
      await expect(message).toBeChecked();
    });

    const cspConsoleMessages = await collectCspViolations(page);
    await test.step("the host page shows the button, which opens its survey", async () => {
      await page.goto(hostPage.url);
      await page.getByRole("button", { name: BUTTON_LABEL }).click();

      const survey = page.locator("#formbricks-modal-container");
      await expect(survey.getByText("What would you like to know?")).toBeVisible();
      await survey.getByRole("textbox").fill("Where do I find the changelog?");
      await survey.getByRole("button", { name: "Finish" }).click();
      await expect(survey.getByText("Thanks!")).toBeVisible();

      // The button's styles live in a nonce'd <style> in its shadow root, so the host page's CSP stays
      // satisfied through the button, the survey and its ending.
      await expectNoCspViolations(page, cspConsoleMessages);
    });

    await test.step("the response and its display carry the creative", async () => {
      await expect
        .poll(
          () =>
            prisma.response.findFirst({
              where: { surveyId: seeded.surveyId },
              select: { finished: true, meta: true },
            }),
          { message: "the response was not stored as finished", timeout: 15_000 }
        )
        .toMatchObject({
          finished: true,
          meta: { openedByCreativeId: creativeId, openedByCreativeName: CREATIVE_NAME },
        });

      const display = await prisma.display.findFirstOrThrow({
        where: { surveyId: seeded.surveyId },
        select: { creativeId: true },
      });
      expect(display.creativeId).toBe(creativeId);
    });

    await test.step("the Impression and the Click are counted", async () => {
      // The events request increments the creative's per-day counters in Redis; the minutely flush only
      // copies them to Postgres, so read the counters instead of waiting up to a minute for it.
      await expect
        .poll(() => readCreativeCounters(creativeId), {
          message: "the Impression and the Click were never counted",
          timeout: 15_000,
        })
        .toEqual({ impressions: 1, clicks: 1 });
    });
  });
});
