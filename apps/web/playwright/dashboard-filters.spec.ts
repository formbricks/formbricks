import { type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { lockedChip } from "./utils/dashboard-filters-fixtures";
import {
  SENTIMENT_FIELD,
  addDashboardViewer,
  addFilterRule,
  dashboardUrl,
  filterChips,
  loginOn,
  setupDashboard,
} from "./utils/dashboards";

// ENG-6896 user stories, "Dashboard filters": anyone who can open a dashboard filters it for themselves in
// the table toolbar (Filter → Advanced filter, chips); those filters live in the page URL and a cookie, never
// on the dashboard. An Owner or Manager can lock the filters they set for everyone: they are saved on the
// dashboard with their values, the server applies them to every chart read, and a Dashboard viewer sees them
// as locked chips it cannot remove.

/** The filters a page URL pins, as `<operator>:<field>` → picked values. */
const urlFilters = (page: Page) => {
  const params = new URL(page.url()).searchParams;
  return { rule: params.get("filter[f1]"), picks: params.getAll("picks[f1]") };
};

test.describe("Dashboard filters", () => {
  test("an editor filters through Advanced filter, and the URL and the next visit carry it @smoke", async ({
    page,
    users,
  }) => {
    const setup = await setupDashboard(users);
    await setup.owner.login();
    const url = dashboardUrl(setup.workspaceId, setup.dashboardId);
    await page.goto(url);
    await expect(page.getByText(setup.chartName)).toBeVisible();

    await addFilterRule(page, { field: "Sentiment", operator: "is", value: "Positive" });

    await expect(filterChips(page)).toContainText("Sentiment is");
    await expect(filterChips(page)).toContainText("Positive");
    await expect
      .poll(() => urlFilters(page))
      .toEqual({ rule: `equals:${SENTIMENT_FIELD}`, picks: ["positive"] });

    // A visit without the filters in the URL restores them from this person's dashboard cookie.
    await page.goto("about:blank");
    await page.goto(url);
    await expect(filterChips(page)).toContainText("Positive");

    // Clearing them is remembered too.
    await filterChips(page).getByRole("button", { name: "Clear all" }).click();
    await expect(filterChips(page)).toHaveCount(0);
    await page.goto("about:blank");
    await page.goto(url);
    await expect(page.getByText(setup.chartName)).toBeVisible();
    await expect(filterChips(page)).toHaveCount(0);

    // A person's own filters are their view: nothing was written to the dashboard.
    const stored = await prisma.dashboard.findUniqueOrThrow({ where: { id: setup.dashboardId } });
    expect(stored.filters).toEqual([]);
  });

  test("an editor locks a filter for everyone; a viewer sees it locked and cannot remove it @smoke", async ({
    page,
    users,
    browser,
  }) => {
    const setup = await setupDashboard(users);
    const viewer = await addDashboardViewer(users, setup);
    await setup.owner.login();
    const url = dashboardUrl(setup.workspaceId, setup.dashboardId);
    await page.goto(url);

    await addFilterRule(page, { field: "Sentiment", operator: "is", value: "Negative" });
    await page.getByRole("button", { name: "Lock for everyone" }).click();
    await expect(page.getByText("Filters locked for everyone who opens this dashboard")).toBeVisible();

    // Locking moves the filter off the editor's own: one locked chip, and the URL pins nothing.
    await expect(lockedChip(page, /Sentiment is Negative, locked/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Lock for everyone" })).toHaveCount(0);
    await expect.poll(() => urlFilters(page).rule).toBeNull();
    const stored = await prisma.dashboard.findUniqueOrThrow({ where: { id: setup.dashboardId } });
    expect(stored.filters).toEqual([
      expect.objectContaining({
        field: SENTIMENT_FIELD,
        operator: "equals",
        label: "Sentiment",
        values: ["negative"],
      }),
    ]);

    // The viewer, in a browser of its own, sees the same chip locked, with no way to take it off.
    const viewerContext = await browser.newContext();
    try {
      const viewerPage = await viewerContext.newPage();
      await loginOn(viewerPage, viewer.id);
      await viewerPage.goto(url);
      await expect(viewerPage.getByText(setup.chartName)).toBeVisible();
      await expect(lockedChip(viewerPage, /Sentiment is Negative, locked/)).toBeVisible();
      await expect(filterChips(viewerPage).getByRole("button", { name: /^(Unlock|Remove) / })).toHaveCount(0);
    } finally {
      await viewerContext.close();
    }

    // The editor unlocks it, and the dashboard holds no filter again.
    await filterChips(page)
      .getByRole("button", { name: /^Unlock .*Sentiment/ })
      .click();
    await expect(page.getByText("Filter unlocked for everyone")).toBeVisible();
    await expect(filterChips(page)).toHaveCount(0);
    await expect
      .poll(
        async () => (await prisma.dashboard.findUniqueOrThrow({ where: { id: setup.dashboardId } })).filters
      )
      .toEqual([]);
  });
});
