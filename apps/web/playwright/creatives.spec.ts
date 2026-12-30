import { type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { seedAppSurvey } from "./utils/app-survey";
import { clickUntilVisible } from "./utils/click-until";
import { readCreativeCounters } from "./utils/creative-counters";
import { hasCreativesLicense } from "./utils/license";
import { SAME_ORIGIN_HEADERS } from "./utils/same-origin";
import {
  SDK_SCRIPTS,
  type SdkHostPage,
  ageDisplays,
  collectCspViolations,
  configuredAppUrl,
  expectNoCspViolations,
  serveSdkHostPage,
} from "./utils/sdk-host-page";
import { OPEN_TEXT_PRESET_HEADLINE, SEEDED_ENDING_HEADLINE, seedPublishedSurvey } from "./utils/seed";

/**
 * The Creatives journey (ENG-4007): the only place the server's delivery payload, the SDK's creative
 * renderer, the survey renderer it opens, attribution and counting meet. A feedback button published
 * through API v3 shows on the JS SDK host page, opens its survey, the response records the creative,
 * and the Impression and the Click are counted.
 *
 * Counting is asserted on the raw Redis counters the events endpoint writes, not on the summary: counts
 * reach the summary only through the minutely `creative-stats.flush` job, and waiting up to a minute for
 * it was most of this journey's runtime. The flush from these counters to the stats is covered by
 * `modules/ee/creatives/lib/stats-flush.integration.test.ts`.
 *
 * The instance's Enterprise license must include Creatives (ENG-6602); the journey checks that first,
 * instead of failing on a button that never renders.
 */

const CREATIVE_NAME = "Site feedback tab";
const BUTTON_LABEL = "Share feedback";

// Both web SDK scripts until 7.0 (ADR 0072): the old JS Core and the web shell.
for (const sdkScript of SDK_SCRIPTS) {
  test.describe(`Creatives (${sdkScript.name}, ${sdkScript.path})`, () => {
    let hostPage: SdkHostPage;
    let workspaceId = "";

    test.beforeAll(async () => {
      hostPage = await serveSdkHostPage({
        appUrl: configuredAppUrl(),
        getWorkspaceId: () => workspaceId,
        scriptPath: sdkScript.path,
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
        const popup = typeGroup.getByRole("radio", { name: /^Pop-up/ });

        await feedbackButton.press("ArrowRight");
        await expect(banner).toBeChecked();
        await expect(banner).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(dialog.getByRole("button", { name: "Continue" })).toBeFocused();
        await page.keyboard.press("Shift+Tab");
        await expect(banner).toBeFocused();
        await page.keyboard.press("ArrowDown");
        await expect(popup).toBeChecked();
        // The last type wraps around to the first.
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
      const countedFrom = new Date();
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

      await test.step("the Impression and the Click are counted for the host page", async () => {
        // The SDK sends a page view's events 2 s after the first of them; the events endpoint adds them to
        // the day's raw counters, which the minutely flush later copies to the stats the summary reads.
        // The raw counters are asserted here, so the journey does not wait for that flush.
        const countedPage = `${new URL(hostPage.url).host}/`;
        await expect
          .poll(() => readCreativeCounters(creativeId, countedPage, [countedFrom, new Date()]), {
            message: "the Impression and the Click were never counted",
            timeout: 15_000,
          })
          .toEqual({ devices: { impressions: 1, clicks: 1 }, page: { impressions: 1, clicks: 1 } });
      });
    });
  });
}

const POPUP_NAME = "Online banking Pop-up";
const WEB_SHELL = (() => {
  const script = SDK_SCRIPTS.find(({ name }) => name === "web shell");
  if (!script) throw new Error("SDK_SCRIPTS has no web shell entry");
  return script;
})();
const POPUP_HEADLINE = "Tell us about online banking";

/** Publishes a Pop-up with a Headline and the survey through API v3, as the signed-in user. */
const publishPopup = async (page: Page, workspaceId: string, surveyId: string): Promise<string> => {
  // A held survey must be visible to the whole workspace with no visibility change pending.
  await expect
    .poll(
      async () =>
        (
          await prisma.survey.findUniqueOrThrow({
            where: { id: surveyId },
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
      name: POPUP_NAME,
      type: "popup",
      status: "inProgress",
      content: {
        accessibleName: null,
        sections: [
          {
            id: "s1",
            background: { type: "none" },
            contentPosition: "middle",
            contentBackground: null,
            items: [
              { id: "h1", type: "headline", text: { "en-US": POPUP_HEADLINE } },
              { id: "q1", type: "survey", surveyId },
            ],
          },
        ],
      },
      destination: null,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  const { data } = (await response.json()) as { data: { id: string; displayStatus: string } };
  expect(data.displayStatus).toBe("active");
  return data.id;
};

/** Waits until SDK Core has decided about the page's Pop-ups and nothing it would load is on its way. */
const waitForPopupDecision = async (page: Page): Promise<void> => {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        (
          window as unknown as { formbricks: { on: (name: string, listener: () => void) => void } }
        ).formbricks.on("formbricks_setup_successful", () => resolve());
      })
  );
  await page.waitForLoadState("networkidle");
};

/**
 * The Pop-up journey: a Pop-up holding an Intercept survey opens on the host page, the survey runs inside
 * it from its first card to its ending, and Esc closes it. Only the current website script draws Pop-ups
 * (the old JS Core never receives them, ADR 0108), so this journey runs on the web shell alone. Its
 * drawing code arrives as a second file (`/js/sdk/web-popup.js`, ADR 0110), loaded under the same
 * customer-style CSP as the feedback button journey.
 */
test.describe(`Creatives: Pop-up (${WEB_SHELL.name}, ${WEB_SHELL.path})`, () => {
  let hostPage: SdkHostPage;
  let workspaceId = "";

  test.beforeAll(async () => {
    hostPage = await serveSdkHostPage({
      appUrl: configuredAppUrl(),
      getWorkspaceId: () => workspaceId,
      scriptPath: WEB_SHELL.path,
    });
  });

  test.afterAll(async () => {
    await hostPage.close();
  });

  test("a Pop-up shows its survey inside, keeps its content to the ending and closes with Esc", async ({
    page,
    users,
  }) => {
    const user = await users.create({ skipSurveySeed: true });
    if (!user.workspaceId) throw new Error("users.create() did not return a workspaceId");
    workspaceId = user.workspaceId;
    // Shown once: the reload at the end proves the Pop-up follows its survey's Display options.
    const survey = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      type: "app",
      name: "Pop-up survey",
      data: { displayOption: "displayOnce" },
    });
    await user.login();

    const licensed = await test.step("the instance's license includes Creatives", () =>
      hasCreativesLicense(page.request, workspaceId));
    expect(
      licensed,
      "the instance's Enterprise license must include Creatives (403 creatives_not_entitled)"
    ).toBe(true);

    const popupId = await test.step("publish a Pop-up with a Headline and the survey through API v3", () =>
      publishPopup(page, workspaceId, survey.id));

    const cspConsoleMessages = await collectCspViolations(page);
    const dialog = page.getByRole("dialog", { name: POPUP_HEADLINE });
    // The survey stays in the page's DOM, a child of the Pop-up's host shown through its slot (ADR 0107).
    const surveyInPopup = page.locator("#formbricks-popup-survey");

    await test.step("the Pop-up opens on the host page with the survey's first card inside", async () => {
      await page.goto(hostPage.url);
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("heading", { name: POPUP_HEADLINE })).toBeVisible();
      await expect(surveyInPopup.getByText(OPEN_TEXT_PRESET_HEADLINE)).toBeVisible();
    });

    await test.step("the visitor answers; the headline stays on the ending card", async () => {
      await surveyInPopup.getByRole("textbox").fill("The new transfer screen is clear.");
      await surveyInPopup.getByRole("button", { name: "Finish" }).click();
      await expect(surveyInPopup.getByText(SEEDED_ENDING_HEADLINE)).toBeVisible();
      await expect(dialog.getByRole("heading", { name: POPUP_HEADLINE })).toBeVisible();
    });

    await test.step("with focus in the Pop-up, Esc closes it", async () => {
      // Esc closes a Pop-up only while focus is in it: its shadow tree (the host is the document's
      // active element then) or the survey slotted into it. Focus going back on close is proven in
      // packages/creatives/src/popup-focus.test.ts.
      await expect
        .poll(() =>
          page.evaluate(() => {
            const host = document.getElementById("formbricks-popup-survey")?.parentElement;
            const focused = document.activeElement;
            return !!host && !!focused && (focused === host || host.contains(focused));
          })
        )
        .toBe(true);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(surveyInPopup).toHaveCount(0);
      await expectNoCspViolations(page, cspConsoleMessages);
    });

    await test.step("the Display records the Pop-up, and a reload doesn't show it again", async () => {
      await expect
        .poll(
          () => prisma.response.findFirst({ where: { surveyId: survey.id }, select: { finished: true } }),
          { message: "the response was not stored as finished", timeout: 15_000 }
        )
        .toMatchObject({ finished: true });
      const displays = await prisma.display.findMany({
        where: { surveyId: survey.id },
        select: { creativeId: true },
      });
      expect(displays).toEqual([{ creativeId: popupId }]);

      // The survey shows once, so the Pop-up holding it no longer opens on its own. SDK Core decides that
      // when setup completes, before it would fetch the survey; waiting for setup and then for the network
      // to go quiet lets a wrongly scheduled Pop-up fetch its survey, load its drawing code and draw.
      await page.reload();
      await waitForPopupDecision(page);
      await expect(dialog).toHaveCount(0);
      expect(await prisma.display.count({ where: { surveyId: survey.id } })).toBe(1);
    });
  });

  // ENG-8623, ADR 0128: a Pop-up has no recontact setting of its own.
  test("a Pop-up follows its survey's days: shows again after them, and never after a response", async ({
    page,
    users,
  }) => {
    const user = await users.create({ skipSurveySeed: true });
    if (!user.workspaceId) throw new Error("users.create() did not return a workspaceId");
    workspaceId = user.workspaceId;
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      type: "app",
      data: { displayOption: "displayOnce", displayIntervalDays: 30 },
    });
    await user.login();
    const popupId = await publishPopup(page, workspaceId, surveyId);

    await test.step("the Pop-up's Recontact options card names the survey's days", async () => {
      await page.goto(`/workspaces/${workspaceId}/creatives/${popupId}/edit`);
      await clickUntilVisible(
        page.getByRole("button", { name: "Settings", exact: true }),
        page.getByText("The survey shows: Every 30 days until they respond · No cooldown")
      );
    });

    const dialog = page.getByRole("dialog", { name: POPUP_HEADLINE });
    const surveyInPopup = page.locator("#formbricks-popup-survey");
    const expectShown = async (displays: number) => {
      await page.goto(hostPage.url);
      await expect(surveyInPopup.getByText(OPEN_TEXT_PRESET_HEADLINE)).toBeVisible();
      await expect
        .poll(() => prisma.display.count({ where: { surveyId, creativeId: popupId } }), { timeout: 15_000 })
        .toBe(displays);
    };
    const expectStaysAway = async (displays: number) => {
      await page.goto(hostPage.url);
      await waitForPopupDecision(page);
      await expect(dialog).toHaveCount(0);
      expect(await prisma.display.count({ where: { surveyId } })).toBe(displays);
    };

    await test.step("the visitor sees the Pop-up, comes back and doesn't see it", async () => {
      await expectShown(1);
      await expectStaysAway(1);
    });

    await test.step("31 days later they see it again, and respond", async () => {
      expect(await ageDisplays(page, surveyId, 31)).toBe(1);
      await expectShown(2);
      await surveyInPopup.getByRole("textbox").fill("The new transfer screen is clear.");
      await surveyInPopup.getByRole("button", { name: "Finish" }).click();
      await expect
        .poll(() => prisma.response.count({ where: { surveyId, finished: true } }), { timeout: 15_000 })
        .toBe(1);
    });

    await test.step("after the response they never see it again, however much later", async () => {
      expect(await ageDisplays(page, surveyId, 400)).toBe(2);
      await expectStaysAway(2);
    });
  });
});
