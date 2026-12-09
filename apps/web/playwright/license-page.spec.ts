import { type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";

// ENG-7849: the self-hosted License page is where every upsell lands. Which view it shows depends on the
// instance's key (none or Lite: Lite, Pro and the Experience Suite band; Pro: "Add a workspace" and the
// band; a contract: the module list), and CI's key is whatever the secret holds, so these tests assert
// what holds for every key: no price, outbound links through `formbricks.com/go`, offers and the module
// list never together, and buttons for owners and managers only.

const ACTION_NAMES =
  /^(Request free Lite license|Buy Pro license|Add a workspace|Talk to us|Request feature)/;

const openLicensePage = async (page: Page, organizationId: string) => {
  await page.goto(`/organizations/${organizationId}/settings/enterprise`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
};

test.describe("License page (ENG-7849)", () => {
  test("an owner sees either the offers or the module list, with no price", async ({ page, users }) => {
    const owner = await users.create();
    await owner.login();
    await openLicensePage(page, owner.organizationId!);

    // The settings shell has no <main> landmark, so check the whole page for a price.
    await expect(page.locator("body")).not.toContainText("$");

    const band = page.getByRole("region", { name: "Experience Suite" });
    const moduleList = page.getByText("Experience Suite features");
    const showsOffers = await band.isVisible();

    if (showsOffers) {
      await expect(moduleList).toHaveCount(0);
      await expect(band.getByRole("link", { name: "Talk to us" })).toHaveAttribute(
        "href",
        /^https:\/\/formbricks\.com\/go\//
      );
      const proLink = page.getByRole("link", { name: /^(Buy Pro license|Add a workspace)/ });
      await expect(proLink).toHaveAttribute("href", /^https:\/\/formbricks\.com\/go\//);
    } else {
      await expect(moduleList).toBeVisible();
      await expect(
        page.getByRole("link", { name: /^(Buy Pro license|Request free Lite license)/ })
      ).toHaveCount(0);
      for (const link of await page.getByRole("link", { name: /^Request feature/ }).all()) {
        await expect(link).toHaveAttribute("href", /^https:\/\/formbricks\.com\/go\/request-feature\?/);
      }
    }
  });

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
