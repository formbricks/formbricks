import { createId } from "@paralleldrive/cuid2";
import { type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { type TSurveyEnding } from "@formbricks/types/surveys/types";
import { transformQuestionsToBlocks } from "@/app/lib/api/survey-transformation";
import { test } from "./lib/fixtures";

/**
 * **A link survey that crashes before React runs recovers (ENG-7616).**
 *
 * The watchdog's decisions are unit tested in `modules/survey/link/lib/boot-recovery.test.tsx`. Only a
 * real browser shows that the inline script actually runs under the page's CSP, hears a chunk that
 * fails to parse, and that the layout's marker tells it the page booted. The broken chunk is the shape
 * production saw (ENG-6628): HTTP 200, a JavaScript content type, an HTML body.
 */
type TLegacyQuestions = Parameters<typeof transformQuestionsToBlocks>[0];

const QUESTION = "How was your day?";
const MESSAGE = "This survey couldn't load.";
const BOOTED_FLAG = "__formbricksLinkSurveyBooted";
const BROKEN_CHUNK = "<!DOCTYPE html><html><body>Not found</body></html>";

const seedSurvey = async (workspaceId: string, createdBy: string): Promise<string> => {
  const endings = [
    { id: createId(), type: "endScreen" as const, headline: { default: "Thanks!" } },
  ] as unknown as TSurveyEnding[];
  const questions = [
    {
      id: createId(),
      type: "openText",
      headline: { default: QUESTION },
      required: true,
      inputType: "text",
      charLimit: { enabled: false },
    },
  ];

  const survey = await prisma.survey.create({
    data: {
      workspaceId,
      createdBy,
      name: "Boot recovery survey",
      type: "link",
      status: "inProgress",
      welcomeCard: { enabled: false, timeToFinish: false, showResponseCount: false },
      blocks: transformQuestionsToBlocks(
        questions as unknown as TLegacyQuestions,
        endings
      ) as unknown as Prisma.InputJsonValue[],
      endings: endings as unknown as Prisma.InputJsonValue[],
    },
    select: { id: true },
  });
  return survey.id;
};

/**
 * Counts requests for the page document itself, so a reload shows up as a second one. `framenavigated`
 * would also count the history updates the survey makes.
 */
const countDocumentLoads = (page: Page): (() => number) => {
  let loads = 0;
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) loads++;
  });
  return () => loads;
};

const collectCspViolations = (page: Page): string[] => {
  const violations: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) violations.push(message.text());
  });
  return violations;
};

test.describe("Link survey boot recovery", () => {
  let surveyUrl: string;

  test.beforeEach(async ({ users }) => {
    const user = await users.create({ skipSurveySeed: true });
    if (!user.workspaceId) throw new Error("users.create() did not return a workspaceId");
    surveyUrl = `/s/${await seedSurvey(user.workspaceId, user.id)}`;
  });

  test("a chunk served as HTML reloads once, then shows the message, and Reload recovers once the chunk is fixed", async ({
    page,
  }) => {
    const cspViolations = collectCspViolations(page);
    const documentLoads = countDocumentLoads(page);
    let chunksBroken = true;
    await page.route("**/_next/static/chunks/**/*.js", async (route) => {
      if (!chunksBroken) return route.continue();
      await route.fulfill({ status: 200, contentType: "application/javascript", body: BROKEN_CHUNK });
    });

    await page.goto(surveyUrl);

    const message = page.getByRole("alert").filter({ hasText: MESSAGE });
    await expect(message).toBeVisible({ timeout: 30_000 });
    expect(documentLoads()).toBe(2);

    // No loop: the second failure ends on the message, with no further reload.
    await page.waitForTimeout(5000);
    expect(documentLoads()).toBe(2);

    chunksBroken = false;
    await message.getByRole("button", { name: "Reload page" }).click();

    await expect(page.getByText(QUESTION)).toBeVisible({ timeout: 30_000 });
    await expect(message).toBeHidden();
    expect(cspViolations).toEqual([]);
  });

  test("an error before boot that the survey survives changes nothing", async ({ page }) => {
    const documentLoads = countDocumentLoads(page);
    // A browser extension's error, raised before the survey has booted.
    await page.addInitScript((flag) => {
      document.addEventListener("DOMContentLoaded", () => {
        (window as unknown as Record<string, unknown>).__bootedAtNoise = (
          window as unknown as Record<string, unknown>
        )[flag];
        window.dispatchEvent(new ErrorEvent("error", { message: "extension noise" }));
      });
    }, BOOTED_FLAG);

    await page.goto(surveyUrl);
    await expect(page.getByText(QUESTION)).toBeVisible({ timeout: 30_000 });
    expect(
      await page.evaluate(() => (window as unknown as Record<string, unknown>).__bootedAtNoise)
    ).not.toBe(true);

    // Past the grace period: no reload and no message.
    await page.waitForTimeout(5000);
    expect(documentLoads()).toBe(1);
    await expect(page.getByText(MESSAGE)).toBeHidden();
  });
});
