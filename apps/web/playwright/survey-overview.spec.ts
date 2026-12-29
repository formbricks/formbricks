import { expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { clickUntilVisible } from "./utils/click-until";
import { seedPublishedSurvey } from "./utils/seed";
import { clearAllFilters, setTableSort, tableRow, toggleQuickFilter } from "./utils/table-toolbar";

const getWorkspaceIdsForEmail = async (email: string) => {
  const user = await prisma.user.findUnique({
    where: {
      email,
    },
    select: {
      id: true,
      memberships: {
        select: {
          organizationId: true,
          organization: {
            select: {
              workspaces: {
                select: {
                  id: true,
                },
                take: 1,
              },
            },
          },
        },
        take: 1,
      },
    },
  });

  const membership = user?.memberships[0];
  const workspace = membership?.organization.workspaces[0];

  if (!user || !membership || !workspace) {
    throw new Error(`Workspace not found for email: ${email}`);
  }

  return {
    userId: user.id,
    organizationId: membership.organizationId,
    workspaceId: workspace.id,
  };
};

test.describe("Survey overview", () => {
  test("loads surveys, applies filters and sort, and paginates with load more", async ({ page, users }) => {
    const timestamp = Date.now();
    const email = `overview-v3-${timestamp}@example.com`;
    const name = `overview-v3-${timestamp}`;
    const targetSurveyName = `Target Survey ${timestamp}`;
    const pausedSurveyName = `Paused Survey ${timestamp}`;
    const appSurveyName = `App Survey ${timestamp}`;
    const paginatedSurveyName = `Paginated Survey ${timestamp}`;
    const user = await users.create({
      email,
      name,
      workspaceName: "Overview Workspace",
    });
    const { id: userId, workspaceId } = user;
    if (!workspaceId) throw new Error("Workspace not seeded for the test user");

    await user.login();

    const surveyDefinitions: Array<{
      name: string;
      status: "draft" | "paused";
      type: "link" | "app";
    }> = [
      { name: paginatedSurveyName, status: "draft", type: "link" },
      { name: "Overview Survey 01", status: "draft", type: "link" },
      { name: "Overview Survey 02", status: "paused", type: "link" },
      { name: "Overview Survey 03", status: "draft", type: "link" },
      { name: "Overview Survey 04", status: "paused", type: "link" },
      { name: "Overview Survey 05", status: "draft", type: "link" },
      { name: "Overview Survey 06", status: "paused", type: "link" },
      { name: "Overview Survey 07", status: "draft", type: "link" },
      { name: "Overview Survey 08", status: "paused", type: "link" },
      { name: "Overview Survey 09", status: "draft", type: "link" },
      { name: appSurveyName, status: "draft", type: "app" },
      { name: pausedSurveyName, status: "paused", type: "link" },
      { name: targetSurveyName, status: "draft", type: "link" },
    ];

    for (const surveyDefinition of surveyDefinitions) {
      await seedPublishedSurvey({
        workspaceId,
        userId,
        name: surveyDefinition.name,
        status: surveyDefinition.status,
        type: surveyDefinition.type,
        elements: "none",
      });
    }

    // Hold the scripts so the first search always lands in the server-rendered toolbar, before hydration.
    const searchFilled = Promise.withResolvers<void>();
    await page.route("**/*.js*", async (route) => {
      await searchFilled.promise;
      await route.continue();
    });
    await page.goto(`/workspaces/${workspaceId}/surveys`, { waitUntil: "commit" });
    await expect(page.getByText(targetSurveyName, { exact: true })).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(pausedSurveyName, { exact: true })).toBeVisible();
    await expect(page.getByText(appSurveyName, { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Load more" })).toBeVisible();
    await expect(page.getByTestId("table-match-count")).toHaveText("14 results");

    await test.step("search narrows the list and survives a reload", async () => {
      const search = page.getByPlaceholder("Search by survey name");
      const expectTargetOnly = async () => {
        await expect(page).toHaveURL((url) => url.searchParams.get("search") === targetSurveyName);
        await expect(search).toHaveValue(targetSurveyName);
        await expect(page.getByTestId("table-match-count")).toHaveText("1 result");
        await expect(page.getByText(targetSurveyName, { exact: true })).toBeVisible();
        await expect(page.getByText(pausedSurveyName, { exact: true })).toHaveCount(0);
        await expect(page.getByText(appSurveyName, { exact: true })).toHaveCount(0);
      };

      await search.fill(targetSurveyName);
      searchFilled.resolve();
      await page.waitForLoadState();
      await page.unroute("**/*.js*");
      await expectTargetOnly();
      await page.reload();
      await expectTargetOnly();
      await page.getByRole("button", { name: "Clear search" }).click();
      await expect(page.getByText(pausedSurveyName, { exact: true })).toBeVisible();
    });

    await test.step("quick filters show as chips, narrow the list and survive a reload", async () => {
      await toggleQuickFilter(page, "Status", "Draft");
      await expect(page.getByText(targetSurveyName, { exact: true })).toBeVisible();
      await expect(page.getByText(pausedSurveyName, { exact: true })).toHaveCount(0);

      await toggleQuickFilter(page, "Type", "Link");
      await expect(page.getByText(appSurveyName, { exact: true })).toHaveCount(0);
      await expect(page).toHaveURL(/filter%5Bstatus%5D%5Bin%5D=draft/);

      await page.reload();
      await expect(page.getByText(appSurveyName, { exact: true })).toHaveCount(0);
      await expect(page.getByText(pausedSurveyName, { exact: true })).toHaveCount(0);
    });

    await test.step("sort comes from the gear and Clear all brings everything back", async () => {
      await setTableSort(page, "Created at");
      await expect(page).toHaveURL(/sortBy=createdAt/);

      await clearAllFilters(page);
      await expect(page.getByText(appSurveyName, { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Load more" })).toBeVisible();
    });

    await page.getByRole("button", { name: "Load more" }).click();
    await expect(page.getByText(paginatedSurveyName, { exact: true })).toBeVisible();
  });

  test("keeps draft-only actions and optimistically deletes the last survey into the template state", async ({
    page,
    users,
  }) => {
    const timestamp = Date.now();
    const email = `overview-delete-${timestamp}@example.com`;
    const name = `overview-delete-${timestamp}`;
    const surveyName = `Delete Me ${timestamp}`;
    const user = await users.create({
      email,
      name,
      workspaceName: "Delete Workspace",
      skipSurveySeed: true,
    });
    const { id: userId, workspaceId } = user;
    if (!workspaceId) throw new Error("Workspace not seeded for the test user");

    // The workspace's only survey, so deleting it empties the list. List rows only: the overview never
    // opens these surveys, so they carry no elements.
    const survey = await seedPublishedSurvey({
      workspaceId,
      userId,
      name: surveyName,
      status: "draft",
      elements: "none",
    });

    await user.login();
    await page.goto(`/workspaces/${workspaceId}/surveys`);
    await expect(page.getByText(surveyName, { exact: true })).toBeVisible({ timeout: 10000 });

    let releaseDeleteRequest: (() => void) | undefined;
    let resolveDeleteStarted: (() => void) | undefined;
    const deleteStarted = new Promise<void>((resolve) => {
      resolveDeleteStarted = resolve;
    });
    await page.route(`**/api/v3/surveys/${survey.id}`, async (route) => {
      resolveDeleteStarted?.();
      await new Promise<void>((resolveDelete) => {
        releaseDeleteRequest = resolveDelete;
      });
      await route.continue();
    });

    // Duplicate stays visible for users who can manage surveys (works on drafts too —
    // it creates another draft through POST /api/internal/surveys/{id}/copies).
    await clickUntilVisible(
      page.getByTestId("survey-dropdown-trigger"),
      page.getByTestId("duplicate-survey")
    );
    await expect(page.getByText("Copy...", { exact: true })).toHaveCount(0);
    // A draft can be previewed, but its own link opens nothing yet.
    await expect(page.getByRole("menuitem", { name: "Preview", exact: true })).toBeVisible();
    await expect(page.getByTestId("copy-link")).toHaveCount(0);
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete survey", exact: true }).click();

    await deleteStarted;
    await expect(page.getByText(surveyName, { exact: true })).toBeHidden();
    await expect(page.getByText("Start from scratch", { exact: true })).toBeVisible();

    releaseDeleteRequest?.();
    await expect(page.getByText("Survey deleted successfully", { exact: true })).toBeVisible();
  });

  test("shows Preview and Export for every survey to a read-only member, and Copy link for a published link survey", async ({
    page,
    users,
  }) => {
    const timestamp = Date.now();
    const email = `overview-actions-${timestamp}@example.com`;
    const name = `overview-actions-${timestamp}`;
    const linkSurveyName = `Published Link ${timestamp}`;
    const appSurveyName = `Read Only App ${timestamp}`;
    const user = await users.create({
      email,
      name,
      workspaceName: "Action Workspace",
    });
    const { userId, organizationId, workspaceId } = await getWorkspaceIdsForEmail(email);

    await prisma.membership.update({
      where: {
        userId_organizationId: {
          userId,
          organizationId,
        },
      },
      data: {
        role: "member",
      },
    });

    const team = await prisma.team.create({
      data: {
        name: `Read Only Team ${timestamp}`,
        organizationId,
      },
      select: {
        id: true,
      },
    });

    await prisma.teamUser.create({
      data: {
        teamId: team.id,
        userId,
        role: "contributor",
      },
    });

    await prisma.workspaceTeam.create({
      data: {
        teamId: team.id,
        workspaceId,
        permission: "read",
      },
    });

    // Unowned: an owner may manage their own survey, and the read-only role is what this test is about.
    await seedPublishedSurvey({
      workspaceId,
      userId,
      ownerId: null,
      name: linkSurveyName,
      status: "paused",
      elements: "none",
    });
    await seedPublishedSurvey({
      workspaceId,
      userId,
      ownerId: null,
      name: appSurveyName,
      status: "completed",
      type: "app",
      elements: "none",
    });

    await user.login();
    await page.goto(`/workspaces/${workspaceId}/surveys`);
    const linkRow = tableRow(page, "survey-list-table", linkSurveyName);
    await clickUntilVisible(
      linkRow.getByTestId("survey-dropdown-trigger"),
      page.getByRole("menuitem", { name: "Preview", exact: true })
    );
    await expect(page.getByTestId("copy-link")).toBeVisible();

    await page.keyboard.press("Escape");

    // Anyone who can see a survey can preview and export it, so a read-only member's app survey row has a
    // menu holding just those two.
    const appRow = tableRow(page, "survey-list-table", appSurveyName);
    await clickUntilVisible(
      appRow.getByTestId("survey-dropdown-trigger"),
      page.getByTestId("survey-export-submenu")
    );
    await expect(page.getByRole("menuitem")).toHaveText(["Preview", "Export"]);
  });
});
