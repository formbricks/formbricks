import { type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { clickUntilVisible } from "./utils/click-until";
import { seedPublishedSurvey } from "./utils/seed";

/**
 * Opens the delete-workspace dialog from the workspace's general settings. The page is read before it
 * hydrates, so the click is retried until the dialog's confirmation field shows.
 */
const openDeleteWorkspaceDialog = (page: Page): Promise<void> =>
  clickUntilVisible(
    page.getByRole("button", { name: "Delete workspace", exact: true }).first(),
    page.locator("#deleteWorkspaceConfirmation")
  );

test("deletes a workspace once its name is confirmed and stays in the same organization", async ({
  page,
  users,
}) => {
  const timestamp = Date.now();
  const workspaceName = `Delete Workspace ${timestamp}`;

  // The user is also a member of a second organization. Created before the user's own organization so
  // it is the first row the unordered organization query returns — that is the organization the pre-fix
  // "/" fallback dropped the user into.
  const otherOrganization = await prisma.organization.create({
    data: {
      name: `Other Organization ${timestamp}`,
      billing: {
        create: {
          limits: { workspaces: 3, monthly: { responses: 1500 } },
          stripeCustomerId: null,
          usageCycleAnchor: new Date(),
        },
      },
      workspaces: { create: { name: `Other Organization Workspace ${timestamp}` } },
    },
    select: { id: true, workspaces: { select: { id: true } } },
  });
  const otherOrganizationWorkspaceId = otherOrganization.workspaces[0].id;

  const user = await users.create({
    email: `workspace-delete-${timestamp}@example.com`,
    name: `workspace-delete-${timestamp}`,
    workspaceName,
  });

  if (!user.workspaceId || !user.organizationId) {
    throw new Error("Workspace or organization not seeded for test user");
  }
  const deletedWorkspaceId = user.workspaceId;

  await prisma.membership.create({
    data: { userId: user.id, organizationId: otherOrganization.id, role: "owner", accepted: true },
  });

  const remainingWorkspace = await prisma.workspace.create({
    data: {
      name: `Remaining Workspace ${timestamp}`,
      organizationId: user.organizationId,
    },
    select: { id: true },
  });

  // Both organizations need a survey so the onboarding redirect does not interfere.
  await Promise.all(
    [remainingWorkspace.id, otherOrganizationWorkspaceId].map((workspaceId) =>
      seedPublishedSurvey({
        workspaceId,
        userId: user.id,
        name: "Remaining Workspace Seed Survey",
        status: "draft",
        elements: "none",
      })
    )
  );

  await user.login();
  await page.goto(`/workspaces/${deletedWorkspaceId}/settings/workspace/general`, {
    waitUntil: "domcontentloaded",
  });

  await test.step("delete stays disabled until the workspace name is typed", async () => {
    await openDeleteWorkspaceDialog(page);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Delete workspace", exact: true })).toBeDisabled();

    // The confirmation is case-insensitive.
    await page.locator("#deleteWorkspaceConfirmation").fill(workspaceName.toUpperCase());
    await expect(dialog.getByRole("button", { name: "Delete workspace", exact: true })).toBeEnabled();
    await dialog.getByRole("button", { name: "Delete workspace", exact: true }).click();

    await expect(page.getByText("Workspace deleted successfully", { exact: true }).first()).toBeVisible();
    await expect
      .poll(async () => prisma.workspace.findUnique({ where: { id: deletedWorkspaceId } }))
      .toBeNull();
  });

  await test.step("land on the remaining workspace of the same organization", async () => {
    await page.waitForURL(`**/workspaces/${remainingWorkspace.id}**`);
    expect(page.url()).not.toContain(otherOrganizationWorkspaceId);

    // The stored "last workspace" must no longer name the deleted one. Exercised through its real
    // reader: "/" resolves a landing workspace from it across every organization the user belongs to.
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.waitForURL(`**/workspaces/${remainingWorkspace.id}**`);
  });

  await test.step("account settings keep the same organization", async () => {
    // Account settings carry no organization in the URL and resolve it from the workspace cookie.
    // This lands on a /workspaces/:id path, so the proxy refreshes that cookie on its own — the test
    // below covers the branch where it does not.
    await page.goto("/account/settings/profile", { waitUntil: "domcontentloaded" });
    // The positive assertion has to settle first: it is what proves the sidebar rendered at all, and
    // without it the `toHaveCount(0)` below would pass on an empty page.
    await expect(
      page.locator(`a[href^="/organizations/${user.organizationId}/settings/"]`).first()
    ).toBeVisible();
    await expect(page.locator(`a[href^="/organizations/${otherOrganization.id}/"]`)).toHaveCount(0);
  });
});

test("keeps the organization in account settings when the delete lands on the onboarding flow", async ({
  page,
  users,
}) => {
  const timestamp = Date.now();
  const workspaceName = `Delete Workspace ${timestamp}`;

  // Seeded before the user's own organization, so it is the row the createdAt-ordered organization
  // query returns first — the organization the `organizations[0]` fallback resolves to.
  const otherOrganization = await prisma.organization.create({
    data: {
      name: `Other Organization ${timestamp}`,
      billing: {
        create: {
          limits: { workspaces: 3, monthly: { responses: 1500 } },
          stripeCustomerId: null,
          usageCycleAnchor: new Date(),
        },
      },
      workspaces: { create: { name: `Other Organization Workspace ${timestamp}` } },
    },
    select: { id: true, workspaces: { select: { id: true } } },
  });

  const user = await users.create({
    email: `workspace-delete-onboarding-org-${timestamp}@example.com`,
    name: `workspace-delete-onboarding-org-${timestamp}`,
    workspaceName,
  });

  if (!user.workspaceId || !user.organizationId) {
    throw new Error("Workspace or organization not seeded for test user");
  }

  await prisma.membership.create({
    data: { userId: user.id, organizationId: otherOrganization.id, role: "owner", accepted: true },
  });

  await seedPublishedSurvey({
    workspaceId: otherOrganization.workspaces[0].id,
    userId: user.id,
    name: "Other Organization Seed Survey",
    status: "draft",
    elements: "none",
  });

  // Deliberately no survey, so the deletion lands on the onboarding flow rather than on a
  // /workspaces/:id path — the branch where the proxy does not refresh the workspace cookie.
  await prisma.workspace.create({
    data: { name: `Remaining Workspace ${timestamp}`, organizationId: user.organizationId },
    select: { id: true },
  });

  await user.login();
  // Visiting the workspace makes it the active one (the proxy stores it in the cookie).
  await page.goto(`/workspaces/${user.workspaceId}/settings/workspace/general`, {
    waitUntil: "domcontentloaded",
  });

  await openDeleteWorkspaceDialog(page);
  const dialog = page.getByRole("dialog");
  await page.locator("#deleteWorkspaceConfirmation").fill(workspaceName);
  await dialog.getByRole("button", { name: "Delete workspace", exact: true }).click();

  await page.waitForURL(`**/organizations/${user.organizationId}/workspaces/new/**`);

  // The cookie still named the workspace we just deleted until the delete action started repointing
  // it, which sent account settings to the *other* organization via the organizations[0] fallback.
  await page.goto("/account/settings/profile", { waitUntil: "domcontentloaded" });
  // The positive assertion has to settle first: it is what proves the sidebar rendered at all, and
  // without it the `toHaveCount(0)` below would pass on an empty page.
  await expect(
    page.locator(`a[href^="/organizations/${user.organizationId}/settings/"]`).first()
  ).toBeVisible();
  await expect(page.locator(`a[href^="/organizations/${otherOrganization.id}/"]`)).toHaveCount(0);
});
