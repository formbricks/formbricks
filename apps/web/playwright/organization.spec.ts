import { expect } from "playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { clickUntilVisible } from "./utils/click-until";
import { invites } from "./utils/mock";
import { seedPublishedSurvey } from "./utils/seed";

/**
 * Inviting from the members page: one member, one Dashboard viewer into a team, and Dashboard viewers in
 * bulk from a CSV. The CSV's size bound is proven by unit tests (`member-csv-import.test.ts` for the
 * planner, `app/api/internal/invites/route.batches.test.ts` for the batch endpoint), so a few rows do here.
 */
test.describe("Invite organization members", () => {
  test("an owner invites a member, a Dashboard viewer and a CSV of Dashboard viewers", async ({
    page,
    users,
  }) => {
    const user = await users.create();
    const { organizationId, workspaceId } = user;
    if (!organizationId || !workspaceId) throw new Error("Organization or workspace not seeded");
    const stamp = `${Date.now()}-${test.info().workerIndex}`;
    const team = await prisma.team.create({
      data: {
        name: `Dashboards ${stamp}`,
        organizationId,
        workspaceTeams: { create: { workspaceId, permission: "read" } },
      },
      select: { id: true, name: true },
    });
    const inviteDialog = page.getByRole("dialog");
    const membersTable = page.getByTestId("members-table");
    // The click is retried: one that lands before hydration is dropped.
    const openInviteDialog = () =>
      clickUntilVisible(
        page.getByRole("button", { name: "Invite member" }),
        inviteDialog.getByLabel("Email")
      );

    await user.login();

    await test.step("invite a member and share the invite link", async () => {
      const inviteEmail = `org-invite-${stamp}@formbricks.com`;

      // Old workspace-scoped org settings URL is redirected to the org-scoped route.
      await page.goto(`/workspaces/${workspaceId}/settings/organization/teams`);
      await page.waitForURL(/\/organizations\/[^/]+\/settings\/teams/);
      await page.locator('[data-testid="members-loading-card"]:first-child').waitFor({ state: "hidden" });

      // Filled in the dialog: the page's Member attributes list has a "Copy email" badge too.
      await openInviteDialog();
      await inviteDialog.getByLabel("Full Name").fill(invites.addMember.name);
      await inviteDialog.getByLabel("Email").fill(inviteEmail);
      await inviteDialog.getByRole("button", { name: "Invite", exact: true }).click();
      await expect(page.locator(".formbricks__toast__success")).toBeVisible({ timeout: 15000 });

      const invitedRow = membersTable.getByRole("row").filter({ hasText: inviteEmail });
      await expect(invitedRow).toBeVisible({ timeout: 10000 });
      await expect(invitedRow.getByText("Invited", { exact: true })).toBeVisible();

      // Share invite link lives in the row's menu (ENG-7474).
      await invitedRow.getByTestId("member-row-menu").click();
      await page.getByRole("menuitem", { name: "Share invite link" }).click();
      await expect(page.locator("#inviteLinkText")).toHaveValue(/\/invite\?token=.+/);
      await page.keyboard.press("Escape");
      await expect(inviteDialog).toBeHidden();
    });

    await test.step("invite one Dashboard viewer", async () => {
      const email = `viewer-${stamp}@example.com`;
      await openInviteDialog();
      await inviteDialog.getByLabel("Full Name").fill("Area Manager");
      await inviteDialog.getByLabel("Email").fill(email);

      await inviteDialog.getByRole("combobox").first().click();
      await page.getByRole("option", { name: /Dashboard Viewer/ }).click();
      await expect(inviteDialog.getByText(/Dashboard Viewers only see dashboards/)).toBeVisible();

      await inviteDialog.getByRole("button", { name: "Invite", exact: true }).click();
      await expect(inviteDialog).toBeHidden();

      const row = membersTable.getByRole("row").filter({ hasText: email });
      await expect(row).toBeVisible();
      await expect(row.getByText("Invited", { exact: true })).toBeVisible();
      await expect(row.getByText("Dashboard Viewer")).toBeVisible();

      const invite = await prisma.invite.findFirstOrThrow({ where: { email, organizationId } });
      expect(invite.role).toBe("dashboard_viewer");
    });

    await test.step("bulk-invite Dashboard viewers into a team from a CSV", async () => {
      const rows = Array.from(
        { length: 3 },
        (_, i) => `Rep ${i},rep-${i}-${stamp}@example.com,Dashboard viewer,"${team.name}"`
      );
      const csv = ["Full Name,Email Address,Organization Role,Teams", ...rows].join("\n");

      await openInviteDialog();
      await inviteDialog.getByText("Bulk invite", { exact: true }).click();
      await page.locator('input[type="file"][accept=".csv"]').setInputFiles({
        name: "viewers.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(csv),
      });
      await expect(page.getByText("3 rows detected")).toBeVisible();
      await page.getByRole("button", { name: "Import" }).click();

      await expect
        .poll(() =>
          prisma.invite.findMany({
            where: { organizationId, email: { endsWith: `${stamp}@example.com`, startsWith: "rep-" } },
            select: { role: true, teamIds: true },
          })
        )
        .toEqual(Array.from({ length: 3 }, () => ({ role: "dashboard_viewer", teamIds: [team.id] })));
    });
  });
});

test.describe("Create, update and delete team", async () => {
  let workspaceId: string | undefined;

  test.beforeEach(async ({ users }) => {
    const user = await users.create();
    await user.login();
    workspaceId = user.workspaceId;
  });

  test("Create and update team", async ({ page }) => {
    // Old workspace-scoped org settings URL is redirected to the org-scoped route.
    await page.goto(`/workspaces/${workspaceId}/settings/organization/teams`);
    await page.waitForURL(/\/organizations\/[^/]+\/settings\/teams/);
    // Retried: a click that lands before hydration is dropped.
    await clickUntilVisible(
      page.getByRole("button", { name: "Create new team" }),
      page.locator("#team-name")
    );
    await page.locator("#team-name").fill("E2E");
    await page.getByRole("button", { name: "Create" }).click();
    await expect(page.getByTestId("teams-table").getByRole("row").filter({ hasText: "E2E" })).toBeVisible();

    await page.getByRole("button", { name: "Manage team" }).click();

    await expect(page.getByRole("heading", { name: "E2E" })).toBeVisible();

    await page.getByPlaceholder("Team name").fill("E2E Updated");

    // A new team starts with no member rows, so add one first.
    await page.getByRole("button", { name: "Add member", exact: true }).click();
    await page.locator("#member-select-0").click();
    await page.locator('[data-slot="command-item"]').first().click();

    await page.locator("#workspace-select-0").click();
    await page.locator('[data-slot="command-item"]').first().click();

    await page.getByRole("button", { name: "Save" }).click();

    // The members table on the same page lists each member's teams too, so look in the teams table.
    await expect(
      page.getByTestId("teams-table").getByRole("row").getByRole("cell", { name: "E2E Updated" })
    ).toBeVisible();

    await page.getByRole("button", { name: "Manage team" }).click();

    await expect(page.getByRole("heading", { name: "E2E Updated" })).toBeVisible();

    await page.locator("#deleteTeamButton").click();

    const deleteTeamDialog = page.getByRole("dialog", { name: "Delete team?" });
    await expect(deleteTeamDialog.getByRole("button", { name: "Delete team", exact: true })).toBeVisible();

    await deleteTeamDialog.getByRole("button", { name: "Delete team", exact: true }).click();

    await expect(page.getByRole("heading", { name: "Members", level: 1 })).toBeVisible();

    await expect(
      page.getByTestId("teams-table").getByRole("row").getByRole("cell", { name: "E2E Updated" })
    ).not.toBeVisible();
  });
});

/**
 * Organization general settings: rename, display time zone, delete. Asserted on what the page shows and what
 * the database holds, so it holds before and after the page moved off server actions (ENG-3984).
 */
test.describe("Organization general settings", () => {
  test("renames the organization, sets its time zone and deletes it", async ({ page, users }) => {
    const run = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
    const user = await users.create({ organizationName: `Org ${run}`, workspaceName: `Workspace ${run}` });
    const { organizationId } = user;
    if (!organizationId) throw new Error("Organization not seeded for the test user");

    // A second organization to land in once this one is gone: the last one can't be deleted.
    const otherOrganization = await prisma.organization.create({
      data: {
        name: `Other Org ${run}`,
        billing: {
          create: {
            limits: { workspaces: 3, monthly: { responses: 1500 } },
            stripeCustomerId: null,
            usageCycleAnchor: new Date(),
          },
        },
        workspaces: { create: { name: `Other Workspace ${run}` } },
        memberships: { create: { userId: user.id, role: "owner", accepted: true } },
      },
      select: { id: true, workspaces: { select: { id: true } } },
    });
    await seedPublishedSurvey({
      workspaceId: otherOrganization.workspaces[0].id,
      userId: user.id,
      name: "Other Organization Seed Survey",
      status: "draft",
      elements: "none",
    });

    await user.login();
    await page.goto(`/organizations/${organizationId}/settings/general`, { waitUntil: "domcontentloaded" });

    const storedOrganization = () =>
      prisma.organization.findUnique({
        where: { id: organizationId },
        select: { name: true, displayTimeZone: true },
      });

    await test.step("rename the organization", async () => {
      // The first input on a freshly loaded page: a fill that lands before hydration never reaches the
      // form, which keeps Save disabled, so refill until the form has it.
      const update = page.getByRole("button", { name: "Save", exact: true });
      await expect(async () => {
        await page.getByPlaceholder("e.g. Acme Inc.").fill(`Renamed Org ${run}`);
        await expect(update).toBeEnabled({ timeout: 2_000 });
      }).toPass({ timeout: 30_000 });
      await update.click();

      await expect(page.getByText("Organization name updated successfully")).toBeVisible();
      await expect.poll(async () => (await storedOrganization())?.name).toBe(`Renamed Org ${run}`);
    });

    await test.step("set the display time zone", async () => {
      await page.getByRole("combobox", { name: "Display time zone" }).click();
      await page.getByPlaceholder("Search", { exact: true }).fill("Lisbon");
      await page.getByRole("option", { name: "Europe/Lisbon" }).click();
      await page.getByRole("button", { name: "Save", exact: true }).click();

      await expect(page.getByText("Display time zone updated successfully")).toBeVisible();
      await expect.poll(async () => (await storedOrganization())?.displayTimeZone).toBe("Europe/Lisbon");

      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(page.getByPlaceholder("e.g. Acme Inc.")).toHaveValue(`Renamed Org ${run}`);
      await expect(page.getByRole("combobox", { name: "Display time zone" })).toContainText("Europe/Lisbon");
    });

    await test.step("delete the organization", async () => {
      // The page was just reloaded: a click that lands before hydration opens nothing, so retry it.
      await clickUntilVisible(
        page.getByRole("button", { name: "Delete organization", exact: true }),
        page.locator("#deleteOrganizationConfirmation")
      );
      await page.locator("#deleteOrganizationConfirmation").fill(`Renamed Org ${run}`);
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Delete organization", exact: true })
        .click();

      await expect(page.getByText("Organization deleted successfully")).toBeVisible();
      await page.waitForURL(new RegExp(`/workspaces/${otherOrganization.workspaces[0].id}/`));
      await expect.poll(storedOrganization).toBeNull();
    });
  });
});
