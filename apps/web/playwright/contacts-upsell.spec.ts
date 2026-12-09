import { expect } from "@playwright/test";
import { test } from "./lib/fixtures";

// Contacts access (ENG-7048, ADR 0070): Upsell shows the UpsellCard on the Contacts pages and on
// Contact directories; On shows the pages. The license is instance-wide, so each test runs only in the
// state it is about: without a key (Contacts is for sale online on a self-hosted instance, so Upsell)
// or with CI's key (On). CI always sets a key, so the upsell test runs only on a local instance without
// one. Hidden (a contract without Contacts) needs a contract license and is not covered here.
const HAS_LICENSE_KEY = Boolean(process.env.ENTERPRISE_LICENSE_KEY);

test.describe("Contacts upsell", () => {
  test("a self-hosted instance without a key shows the Contacts card with 'Get a Pro license'", async ({
    page,
    users,
  }) => {
    test.skip(HAS_LICENSE_KEY, "Needs an instance without a license key: Contacts is On with one.");

    const user = await users.create({ workspaceName: "Contacts Upsell", skipSurveySeed: true });
    if (!user.workspaceId) throw new Error("Workspace not seeded for test");
    await user.login();

    const licensePath = `/organizations/${user.organizationId}/settings/enterprise`;

    for (const path of [
      `/workspaces/${user.workspaceId}/contacts`,
      `/workspaces/${user.workspaceId}/segments`,
      `/workspaces/${user.workspaceId}/attributes`,
      `/organizations/${user.organizationId}/settings/contact-directories`,
    ]) {
      await page.goto(path, { waitUntil: "domcontentloaded" });

      const card = page.getByRole("region", { name: "Send each survey to the right people" });
      await expect(card, path).toBeVisible();
      await expect(card.getByText("Formbricks Pro", { exact: true })).toBeVisible();
      await expect(card.getByRole("heading", { name: "How it works" })).toBeVisible();
      await expect(card.getByRole("listitem")).toHaveCount(3);
      // One button, to the License page in the app; never a price.
      await expect(card.getByRole("link", { name: "Get a Pro license" })).toHaveAttribute(
        "href",
        licensePath
      );
      await expect(card.getByRole("link", { name: "Upgrade to Pro" })).toHaveCount(0);
      await expect(card.getByRole("link", { name: "Learn more" })).toBeVisible();
    }

    await page.getByRole("link", { name: "Get a Pro license" }).click();
    await expect(page).toHaveURL(new RegExp(`${licensePath}$`));
  });

  test("with Contacts on, the Contacts page shows contacts and no card", async ({ page, users }) => {
    test.skip(!HAS_LICENSE_KEY, "Needs CI's license key, which includes Contacts.");

    const user = await users.create({ workspaceName: "Contacts On", skipSurveySeed: true });
    if (!user.workspaceId) throw new Error("Workspace not seeded for test");
    await user.login();

    await page.goto(`/workspaces/${user.workspaceId}/contacts`, { waitUntil: "domcontentloaded" });

    // The fixture gives the workspace a directory, so the page offers the upload.
    await expect(page.getByRole("button", { name: /Upload CSV/ })).toBeEnabled();
    await expect(page.getByText("Formbricks Pro", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Get a Pro license" })).toHaveCount(0);
  });
});
