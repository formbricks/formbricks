import { type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";

// ENG-7849: the self-hosted License page is where every upsell lands. Which view it shows for which key,
// and that its outbound links go through `formbricks.com/go`, are unit tests (license-page-view.test.ts,
// go-links.test.ts). The journey kept here is the one a unit test can't reach: a billing member gets the
// page itself, read-only, rather than a denial.

const ACTION_NAMES =
  /^(Request free Lite license|Buy Pro license|Add a workspace|Talk to us|Request feature)/;

const openLicensePage = async (page: Page, organizationId: string) => {
  await page.goto(`/organizations/${organizationId}/settings/enterprise`, { waitUntil: "domcontentloaded" });
  // The License page's own heading, so a "Page not found" can't pass for it.
  await expect(page.getByRole("heading", { level: 1, name: "Enterprise License" })).toBeVisible();
};

test.describe("License page (ENG-7849)", () => {
  test("a billing member reads the page without its buttons", async ({ page, users }) => {
    const owner = await users.create();
    const billingUser = await users.create({ withoutWorkspace: true });
    await prisma.membership.create({
      data: {
        userId: billingUser.id,
        organizationId: owner.organizationId!,
        role: "billing",
        accepted: true,
      },
    });

    await billingUser.login();
    await openLicensePage(page, owner.organizationId!);

    await expect(page.getByRole("link", { name: ACTION_NAMES })).toHaveCount(0);
  });
});
