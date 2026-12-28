import { expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import {
  addDashboardViewer,
  dashboardUrl,
  filterChips,
  setupDashboard,
  waitForOutboxDelivered,
} from "./utils/dashboards";
import { createHubRecords, deleteHubTenant, isHubAndCubeReachable } from "./utils/hub";

// ENG-6896 user stories, "Dashboard viewer role": a Dashboard viewer lands on the dashboards of the
// workspaces its teams can access, is kept out of the rest of the product, reads charts and cannot edit a
// dashboard. ADR-0025 decides the role in SpiceDB. Filtering, and locked filters, are in
// dashboard-filters.spec.ts; inviting Dashboard viewers, one or from a CSV, is in organization.spec.ts.
// What a viewer with no team grant is shown is decided server-side and covered by
// modules/ee/analysis/lib/dashboard-viewer-access*.integration.test.ts.

test.describe("Dashboard viewer", () => {
  test("lands on its dashboards and reads one it was granted, with no way to edit it @smoke", async ({
    page,
    users,
  }) => {
    const setup = await setupDashboard(users);
    const viewer = await addDashboardViewer(users, setup);

    await viewer.login({ openApp: true });

    await test.step("land on the dashboard list and open the granted dashboard", async () => {
      await expect(page).toHaveURL(new RegExp(`/workspaces/${setup.workspaceId}/dashboards/?$`));
      await page.getByRole("link", { name: setup.dashboardName }).click();
      await expect(page).toHaveURL(new RegExp(dashboardUrl(setup.workspaceId, setup.dashboardId)));
      await expect(page.getByText(setup.chartName)).toBeVisible();
    });

    await test.step("read the dashboard with no way to edit it", async () => {
      const toolbar = page.getByRole("toolbar", { name: "Action buttons" });
      await expect(toolbar.getByRole("button", { name: "Refresh" })).toBeVisible();
      await expect(toolbar.getByRole("button", { name: "Edit" })).toHaveCount(0);
      await expect(toolbar.getByRole("button", { name: "Delete" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Add charts" })).toHaveCount(0);

      // The edit shortcut does nothing for someone who cannot edit: the view stays as it is.
      await page.locator("body").press("e");
      await expect(toolbar.getByRole("button", { name: "Save" })).toHaveCount(0);
      await expect(toolbar.getByRole("button", { name: "Refresh" })).toBeVisible();
      // A viewer filters for themselves, but has nothing to lock for everyone.
      await expect(page.getByTestId("table-filter-button")).toBeVisible();
      await expect(page.getByRole("button", { name: "Lock for everyone" })).toHaveCount(0);
    });
  });

  test("is sent back to its dashboards from a direct link to responses or contacts", async ({
    page,
    users,
  }) => {
    const setup = await setupDashboard(users);
    const viewer = await addDashboardViewer(users, setup);
    const survey = await prisma.survey.findFirstOrThrow({
      where: { workspaceId: setup.workspaceId },
      select: { id: true },
    });

    await viewer.login();

    const base = `/workspaces/${setup.workspaceId}`;
    // Two product pages stand in for the rest: every one goes through getWorkspaceAuth, which sends the
    // role to its dashboards.
    for (const url of [`${base}/surveys/${survey.id}/responses`, `${base}/contacts`]) {
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await expect(page, `viewer must not stay on ${url}`).toHaveURL(
        new RegExp(`/workspaces/${setup.workspaceId}/dashboards/?$`)
      );
    }
  });
});

// ENG-7472 / ENG-7478 / ENG-7484 (Dashboard Access Control): a team dashboard limit, a page team limit and
// a dataset's Dashboard Viewer access narrow what a Dashboard Viewer sees; an owner checks it with View as.
test.describe("Dashboard Viewer access", () => {
  let seededDatasetId: string | undefined;

  test.afterEach(async () => {
    if (seededDatasetId) await deleteHubTenant(seededDatasetId);
    seededDatasetId = undefined;
  });

  test("a viewer sees only what their limits and attributes allow, and an owner views as them", async ({
    page,
    users,
  }) => {
    const setup = await setupDashboard(users);
    const viewer = await addDashboardViewer(users, setup);
    const viewerName = (await prisma.user.findUniqueOrThrow({ where: { id: viewer.id } })).name;

    // A second dashboard the team's limit leaves out.
    const hidden = await prisma.dashboard.create({
      data: {
        name: `Hidden ${setup.dashboardName}`,
        workspaceId: setup.workspaceId,
        createdBy: setup.owner.id,
      },
    });
    await prisma.dashboardPage.create({ data: { dashboardId: hidden.id, name: "Overview", order: 0 } });
    // As the limits write sets it: the selection and the team's `dashboardLimited` flag together.
    await prisma.team.update({
      where: { id: setup.teamId },
      data: { dashboardLimited: true, dashboardLimits: { create: { dashboardId: setup.dashboardId } } },
    });

    // A second page, limited to another team.
    const managers = await prisma.team.create({
      data: {
        name: `Managers ${setup.dashboardName}`,
        organizationId: setup.organizationId,
        workspaceTeams: { create: { workspaceId: setup.workspaceId, permission: "read" } },
      },
    });
    await prisma.dashboardPage.create({
      data: {
        dashboardId: setup.dashboardId,
        name: "Managers only",
        order: 1,
        teamLimits: { create: { teamId: managers.id } },
      },
    });

    // The dataset shows a viewer only the records whose source matches their Region.
    const region = await prisma.memberAttributeKey.create({
      data: { organizationId: setup.organizationId, key: "region", label: "Region" },
    });
    await prisma.memberAttributeValue.create({
      data: {
        attributeKeyId: region.id,
        userId: viewer.id,
        organizationId: setup.organizationId,
        value: "Web",
        normalizedValue: "web",
      },
    });
    await prisma.feedbackDirectoryViewerCondition.create({
      data: {
        feedbackDirectoryId: setup.feedbackDirectoryId,
        field: "FeedbackRecords.sourceName",
        attributeKeyId: region.id,
      },
    });
    // With a live record check, an empty dataset replaces the restricted view with the no-match
    // screen. Give the viewer a matching record so the locked chips stay visible after that check.
    if (await isHubAndCubeReachable()) {
      seededDatasetId = setup.feedbackDirectoryId;
      await createHubRecords([
        {
          tenant_id: seededDatasetId,
          submission_id: "web-response",
          source_type: "formbricks",
          source_id: setup.dashboardId,
          source_name: "Web",
          field_id: "rating",
          field_type: "rating",
          value_number: 4,
        },
      ]);
    }
    for (const id of [setup.dashboardId, hidden.id, setup.teamId, managers.id]) {
      await waitForOutboxDelivered(id);
    }

    // The viewer lands on the dashboard list, so read it there.
    await viewer.login({ openApp: true });
    // The list can walk past empty pages. Wait for a row or a final empty/error state before checking access.
    await page
      .locator(`a[href^="/workspaces/${setup.workspaceId}/dashboards/"]`)
      .or(page.getByText("No dashboards yet", { exact: true }))
      .or(page.getByRole("button", { name: "Retry", exact: true }))
      .first()
      .waitFor();

    // A row's link also reads out its chart count, creator and dates, so find it by the name's title.
    const dashboardLink = (name: string) =>
      page.getByRole("link").filter({ has: page.getByTitle(name, { exact: true }) });
    await expect(dashboardLink(setup.dashboardName)).toBeVisible();
    await expect(dashboardLink(hidden.name)).toHaveCount(0);

    // A shared View as link must load the viewer's own restricted dashboard on the first read.
    const firstRead = page.waitForRequest(
      (request) => new URL(request.url()).pathname === `/api/v3/dashboards/${setup.dashboardId}`
    );
    await page.goto(`${dashboardUrl(setup.workspaceId, setup.dashboardId)}?viewAs=${viewer.id}`);
    expect(new URL((await firstRead).url()).searchParams.has("viewAs")).toBe(false);
    await expect(page.getByText(setup.chartName)).toBeVisible();
    await expect(page.getByRole("button", { name: "Managers only" })).toHaveCount(0);
    const chips = filterChips(page);
    await expect(chips.getByText("Source name", { exact: true })).toBeVisible();
    await expect(chips.getByText("Web", { exact: true })).toBeVisible();
    await page.getByRole("combobox").filter({ hasText: "Choose date range" }).press("Tab");
    await expect(
      page.getByRole("tooltip", { name: "Set by your data access, from your Region attribute" })
    ).toBeVisible();

    // The owner sees every page, and as the viewer sees what the viewer sees.
    await page.context().clearCookies();
    await setup.owner.login();
    await page.goto(dashboardUrl(setup.workspaceId, setup.dashboardId));
    await expect(page.getByRole("button", { name: "Managers only" })).toBeVisible();
    await page.getByRole("button", { name: "View as" }).click();
    await page.getByTestId("dropdown-menu-content").getByPlaceholder("Search").fill(viewerName);
    await page.getByRole("option", { name: new RegExp(viewerName) }).click();

    await expect(page.getByText(`Viewing as ${viewerName}`, { exact: false })).toBeVisible();
    await expect(page.getByRole("button", { name: "Managers only" })).toHaveCount(0);
    await expect(filterChips(page).getByText("Web", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("toolbar", { name: "Action buttons" }).getByRole("button", { name: "Edit" })
    ).toHaveCount(0);

    await page.getByRole("button", { name: "Stop viewing as" }).click();
    await expect(page.getByRole("button", { name: "Managers only" })).toBeVisible();
  });
});
