import { type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { DISTRIBUTIONS_TABLE, openDistributionsTab, seedDistributionsSurvey } from "./utils/distributions";
import { setTableToggle, tableRow } from "./utils/table-toolbar";

/**
 * The Distributions tab (ENG-8348): the row menu's status moves, the Show archived switch and the delete
 * rules, against the real routes. Which items a row offers is unit-tested in `row-menu.test.ts`; this checks
 * the menu, the API and the list stay in step. That only a link survey has the tab is unit-tested in
 * `survey-distributions.test.ts`. Making each kind of distribution is in `distribution-editors.spec.ts`.
 */

const openRowMenu = async (page: Page, name: string) => {
  await tableRow(page, DISTRIBUTIONS_TABLE, name).getByRole("button", { name: "Open options" }).click();
};

/** Picks a row menu item and waits for its toast, so the write has landed before the list is read. */
const runRowAction = async (page: Page, name: string, item: string, toast: string) => {
  await openRowMenu(page, name);
  await page.getByRole("menuitem", { name: item }).click();
  await expect(page.getByText(toast)).toBeVisible();
};

const statusOf = async (id: string) =>
  (await prisma.distribution.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;

test.describe("Distributions tab", () => {
  test("the Distribute button opens the tab, which lists the Survey link first", async ({ page, users }) => {
    const { user, workspaceId, surveyId, addLink } = await seedDistributionsSurvey(users);
    await addLink("Newsletter");
    await user.login();

    await page.goto(`/workspaces/${workspaceId}/surveys/${surveyId}/summary`);
    await page.getByRole("link", { name: "Distribute" }).click();
    await expect(page).toHaveURL(/\/distributions$/);
    await expect(page.getByRole("link", { name: "Distribute" })).toHaveCount(0);

    const rows = page.getByTestId(DISTRIBUTIONS_TABLE).getByRole("row");
    // The header row, then the Survey link, then the Link made after it.
    await expect(rows.nth(1)).toContainText("Survey link");
    await expect(rows.nth(2)).toContainText("Newsletter");
  });

  test("pausing and resuming a Link", async ({ page, users }) => {
    const { user, workspaceId, surveyId, addLink } = await seedDistributionsSurvey(users);
    const link = await addLink("Newsletter");
    await user.login();
    await openDistributionsTab(page, workspaceId, surveyId);

    await runRowAction(page, "Newsletter", "Pause", "Distribution paused");
    await expect(tableRow(page, DISTRIBUTIONS_TABLE, "Newsletter")).toContainText("Paused");
    expect(await statusOf(link.id)).toBe("paused");

    await runRowAction(page, "Newsletter", "Resume", "Distribution resumed");
    await expect(tableRow(page, DISTRIBUTIONS_TABLE, "Newsletter")).toContainText("Active");
    expect(await statusOf(link.id)).toBe("active");
  });

  test("an archived Link shows only with Show archived, and unarchives as paused", async ({
    page,
    users,
  }) => {
    const { user, workspaceId, surveyId, addLink } = await seedDistributionsSurvey(users);
    const link = await addLink("Newsletter");
    await user.login();
    await openDistributionsTab(page, workspaceId, surveyId);

    await runRowAction(page, "Newsletter", "Archive", "Distribution archived");
    await expect(tableRow(page, DISTRIBUTIONS_TABLE, "Newsletter")).toHaveCount(0);
    expect(await statusOf(link.id)).toBe("archived");

    await setTableToggle(page, "Show archived", true);
    await expect(tableRow(page, DISTRIBUTIONS_TABLE, "Newsletter")).toContainText("Archived");

    await openRowMenu(page, "Newsletter");
    await expect(page.getByRole("menuitem")).toHaveText(["Unarchive", "Delete"]);
    await page.getByRole("menuitem", { name: "Unarchive" }).click();
    await expect(page.getByText("Distribution unarchived")).toBeVisible();
    await expect(tableRow(page, DISTRIBUTIONS_TABLE, "Newsletter")).toContainText("Paused");
    expect(await statusOf(link.id)).toBe("paused");
  });

  test("delete: never the Survey link, not with responses, and a Link's invites go with it", async ({
    page,
    users,
  }) => {
    const { user, workspaceId, surveyId, addLink } = await seedDistributionsSurvey(users);
    const answered = await addLink("Answered");
    await prisma.response.create({ data: { surveyId, distributionId: answered.id, finished: true } });
    const invited = await addLink("Partner panel");
    for (const n of [1, 2]) {
      await prisma.surveyInvite.create({
        data: {
          surveyId,
          workspaceId,
          distributionId: invited.id,
          tokenHash: `e2e-${invited.id}-${n}`,
          tokenEncrypted: "encrypted",
          source: "api",
        },
      });
    }
    await user.login();
    await openDistributionsTab(page, workspaceId, surveyId);

    await test.step("the Survey link has no Archive or Delete", async () => {
      await openRowMenu(page, "Survey link");
      await expect(page.getByRole("menuitem", { name: "Pause" })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "Archive" })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "Delete" })).toHaveCount(0);
      await page.keyboard.press("Escape");
    });

    await test.step("a Link with responses can't be deleted", async () => {
      await openRowMenu(page, "Answered");
      await expect(page.getByRole("menuitem", { name: "Delete" })).toBeDisabled();
      await page.keyboard.press("Escape");
    });

    await test.step("deleting a Link says how many invites go with it", async () => {
      await openRowMenu(page, "Partner panel");
      await page.getByRole("menuitem", { name: "Delete" }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("Delete “Partner panel”?");
      await expect(dialog).toContainText("This also deletes 2 invites. Their links stop working.");
      await dialog.getByRole("button", { name: "Delete" }).click();
      await expect(page.getByText("Distribution deleted")).toBeVisible();
      await expect(tableRow(page, DISTRIBUTIONS_TABLE, "Partner panel")).toHaveCount(0);
      expect(await prisma.distribution.count({ where: { id: invited.id } })).toBe(0);
      expect(await prisma.surveyInvite.count({ where: { distributionId: invited.id } })).toBe(0);
    });
  });
});
