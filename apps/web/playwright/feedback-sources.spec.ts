import { expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { clickUntil } from "./utils/click-until";
import { requireLicensedFeature } from "./utils/helper";
import { seedPublishedSurvey } from "./utils/seed";

// The Unify feedback sources page. Reconciling a source's mapping rows when a survey is saved
// (ENG-2064) is a database contract with no browser in it, covered by
// integration/feedback-source-reconciliation.integration.test.ts.

const seedDirectory = async (organizationId: string, workspaceId: string): Promise<string> => {
  const directory = await prisma.feedbackDirectory.create({
    data: { name: `E2E Directory ${workspaceId}`, organizationId },
  });
  // The source carries a composite FK onto this assignment row, so it must exist first.
  await prisma.feedbackDirectoryWorkspace.create({
    data: { feedbackDirectoryId: directory.id, workspaceId },
  });
  return directory.id;
};

/**
 * The sources page itself: add a source from a suggested survey, disable it, delete it. Asserted on what
 * the database holds, so it holds before and after the page moved from server actions onto
 * `/api/internal/feedback-sources` (ENG-3984). The one-click add also asks the Hub to import the
 * survey's past responses; the E2E stack runs without a Hub, so that half is not asserted here.
 */
test.describe("Feedback sources page", () => {
  test("adds a source from a suggested survey, disables it and deletes it", async ({ page, users }) => {
    const user = await users.create({ skipSurveySeed: true });
    const { organizationId, workspaceId } = user;
    if (!organizationId || !workspaceId) throw new Error("Workspace not seeded for the test user");
    const datasetId = await seedDirectory(organizationId, workspaceId);
    // Only a survey past draft, and visible to the whole workspace, is suggested as a source: what
    // `seedPublishedSurvey` writes.
    const survey = { name: `Suggested survey ${Date.now()}` };
    const { id: surveyId } = await seedPublishedSurvey({ workspaceId, userId: user.id, name: survey.name });

    await user.login();

    const storedSource = () =>
      prisma.feedbackSource.findFirst({
        where: { workspaceId, feedbackDirectoryId: datasetId },
        select: { id: true, status: true, formbricksMappings: { select: { surveyId: true } } },
      });
    const sourceRow = () => page.getByRole("row").filter({ hasText: survey.name });

    await page.goto(`/workspaces/${workspaceId}/unify/sources`, { waitUntil: "domcontentloaded" });
    const suggestion = page.getByTestId("feedback-source-suggestion").filter({ hasText: survey.name });
    await requireLicensedFeature(page, suggestion, "Unify Feedback");

    await test.step("add a source from the suggestion", async () => {
      // The page paints before it hydrates, and a click that lands first is dropped.
      await clickUntil(
        suggestion.getByRole("button", { name: "Import responses" }),
        async () => (await storedSource()) !== null,
        () => expect(sourceRow()).toBeVisible({ timeout: 5000 })
      );

      await expect.poll(storedSource).toMatchObject({ status: "active", formbricksMappings: [{ surveyId }] });
      await expect(sourceRow()).toBeVisible();
    });

    await test.step("disable it", async () => {
      await sourceRow().getByRole("button", { name: "Open options" }).click();
      await page.getByRole("menuitem", { name: "Disable" }).click();

      await expect(page.getByText("Feedback source status updated successfully")).toBeVisible();
      await expect.poll(async () => (await storedSource())?.status).toBe("paused");
    });

    await test.step("delete it", async () => {
      await sourceRow().getByRole("button", { name: "Open options" }).click();
      await page.getByRole("menuitem", { name: "Delete" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();

      await expect(page.getByText("Feedback source deleted successfully")).toBeVisible();
      await expect.poll(storedSource).toBeNull();
    });
  });
});
