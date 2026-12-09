import { expect } from "@playwright/test";
import { test } from "./lib/fixtures";

/**
 * Hidden modules (ENG-7846, ADR 0072): an instance without a license key has Analyze (Feedback Data,
 * Dashboards and Charts), Act (Workflows) and Creatives Hidden, because none of them is for sale online.
 * They leave the navigation, a section header with nothing left under it goes too, and opening one of
 * their addresses answers "page not found" instead of an upgrade prompt.
 *
 * Only meaningful on a self-hosted instance with no license key: CI sets one, so there the test skips.
 */
const HAS_LICENSE_KEY = Boolean(process.env.ENTERPRISE_LICENSE_KEY);

test.describe("Hidden modules", () => {
  test.skip(HAS_LICENSE_KEY, "ENTERPRISE_LICENSE_KEY is set: Analyze and Act are not Hidden with a license.");

  test("an instance without a key lists no Analyze, Act or Creatives, and their addresses are not found", async ({
    page,
    users,
  }) => {
    const stamp = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
    const user = await users.create({ name: `hidden-${stamp}`, email: `hidden-${stamp}@example.com` });
    const { workspaceId } = user;
    if (!workspaceId) throw new Error("Workspace not seeded for the test user");
    await user.login();

    await test.step("the navigation lists Ask only", async () => {
      await page.goto(`/workspaces/${workspaceId}/surveys`);
      await expect(page.getByRole("link", { name: "Surveys" })).toBeVisible();
      // Contacts is for sale without a key (Upsell), so it stays.
      await expect(page.getByRole("link", { name: "Contacts" })).toBeVisible();

      await expect(page.getByRole("link", { name: "Feedback Data" })).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Analysis" })).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Workflows" })).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Creatives" })).toHaveCount(0);
      // Analyze and Act have nothing left under them, so their headers are gone too.
      await expect(page.getByText("Analyze", { exact: true })).toHaveCount(0);
      await expect(page.getByText("Act", { exact: true })).toHaveCount(0);
    });

    for (const path of ["dashboards", "charts", "unify/sources", "workflows", "creatives"]) {
      await test.step(`/${path} answers page not found`, async () => {
        await page.goto(`/workspaces/${workspaceId}/${path}`);
        await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
        await expect(page.getByText(/^Upgrade to unlock/)).toHaveCount(0);
      });
    }
  });
});
