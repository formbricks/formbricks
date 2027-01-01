import { type Browser, type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { createUsersFixture } from "./fixtures/users";
import { test } from "./lib/fixtures";
import {
  type DashboardSetup,
  SENTIMENT_FIELD,
  addDashboardViewer,
  addFilterRule,
  dashboardUrl,
  filterChips,
  loginOn,
  setFilterScope,
  setupDashboard,
} from "./utils/dashboards";
import {
  type HubRecord,
  createHubRecords,
  createHubTopics,
  deleteHubTenant,
  deleteHubTopics,
  isHubAndCubeReachable,
  seedSentiments,
} from "./utils/hub";

// "Topic Charts & Dashboard Tweaks" user stories: an editor pins filters for everyone and each person picks
// their own values (Open filters), a click on a Topic filters the dashboard, a Response table shows one row
// per response, Key drivers shows what moves the NPS, and anyone who can open a dashboard downloads it.

const openChip = (page: Page, name: string) =>
  filterChips(page).getByRole("button", { name: new RegExp(`^Edit .*${name}`) });

/** Changes one value of an Open filter in its popover: takes `from` out and puts `to` in. */
const changePick = async (page: Page, { from, to }: { from: string; to: string }) => {
  await openChip(page, "Sentiment").click();
  await page.getByRole("button", { name: /^(Value (of|for)|.* value$)/i }).click();
  await page.getByRole("option", { name: from, exact: true }).click();
  await page.getByRole("option", { name: to, exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("option", { name: to, exact: true })).toBeHidden();
};

test.describe("Open filters", () => {
  test("an editor pins a filter for everyone; a viewer picks another value and keeps it @smoke", async ({
    page,
    users,
    browser,
  }) => {
    const setup = await setupDashboard(users);
    await seedSentiments(setup.feedbackDirectoryId, ["positive", "negative"]);
    await setup.owner.login();
    const url = dashboardUrl(setup.workspaceId, setup.dashboardId);
    await page.goto(url);
    await addFilterRule(page, { field: "Sentiment", operator: "is", value: "Positive" });
    await setFilterScope(page, {
      chip: "Sentiment",
      scope: "Pinned for everyone",
      confirm: "Pin for everyone",
    });
    await expect(page.getByText("Filter pinned for everyone")).toBeVisible();

    const stored = await prisma.dashboard.findUniqueOrThrow({ where: { id: setup.dashboardId } });
    expect(stored.openFilters).toMatchObject([
      { field: SENTIMENT_FIELD, operator: "equals", values: ["positive"] },
    ]);

    const viewerContext = await browser.newContext();
    try {
      const viewer = await addDashboardViewer(users, setup);
      const viewerPage = await viewerContext.newPage();
      await loginOn(viewerPage, viewer.id);
      await viewerPage.goto(url);
      // The editor's value is where a person starts.
      await expect(openChip(viewerPage, "Sentiment")).toContainText("Positive");

      await changePick(viewerPage, { from: "Positive", to: "Negative" });
      await expect(viewerPage.getByRole("button", { name: "Set as default" })).toHaveCount(0);
      await expect(viewerPage.getByRole("combobox", { name: "Who sees it" })).toHaveCount(0);
      await viewerPage.getByRole("button", { name: "Done" }).click();
      await expect(openChip(viewerPage, "Sentiment")).toContainText("Negative");

      await viewerPage.goto("about:blank");
      await viewerPage.goto(url);
      await expect(openChip(viewerPage, "Sentiment")).toContainText("Negative");

      // The next person to sign in on that browser starts from the default, not from these picks.
      // Sign-in refuses a request that carries cookies but no Origin, so what the dashboard kept is put back after.
      const kept = (await viewerContext.cookies()).filter(({ name }) => name.startsWith("fb_dashboard"));
      expect(kept.length).toBeGreaterThan(0);
      await viewerContext.clearCookies();
      const next = await addDashboardViewer(users, setup);
      await loginOn(viewerPage, next.id);
      await viewerContext.addCookies(kept);
      await viewerPage.goto(url);
      await expect(openChip(viewerPage, "Sentiment")).toContainText("Positive");
    } finally {
      await viewerContext.close();
    }

    // The pick is the viewer's alone.
    await page.goto("about:blank");
    await page.goto(url);
    await expect(openChip(page, "Sentiment")).toContainText("Positive");
    const after = await prisma.dashboard.findUniqueOrThrow({ where: { id: setup.dashboardId } });
    expect(after.openFilters).toEqual(stored.openFilters);
  });
});

/** 40 responses, s = 0..39. Every fourth is about Pricing, from an unhappy customer. */
const RESPONSES = 40;
const responseId = (s: number) => `response-${s}`;
const topicOf = (s: number) => ["Pricing", "Booking", "Booking", "Support"][s % 4];
const npsOf = (s: number) => ({ Pricing: 0, Booking: 10, Support: 8 })[topicOf(s)] ?? 0;
/** The viewer's access is limited to North: the first ten responses. */
const regionOf = (s: number) => (s < 10 ? "North" : "South");

const records = (tenantId: string): HubRecord[] =>
  Array.from({ length: RESPONSES }, (_, s) => {
    const base = {
      tenant_id: tenantId,
      submission_id: responseId(s),
      source_type: "survey",
      source_name: "Trip survey",
      collected_at: new Date(Date.UTC(2026, 9, 1, 0, s)).toISOString(),
      metadata: { embedded_data: { Region: regionOf(s) } },
    };
    return [
      { ...base, field_id: "nps", field_type: "nps" as const, value_number: npsOf(s) },
      {
        ...base,
        field_id: "comment",
        field_type: "text" as const,
        value_text: `Comment ${s} on ${topicOf(s)}`,
      },
    ];
  }).flat();

const M = (name: string) => `FeedbackRecords.${name}`;
const CHARTS = [
  {
    name: "NPS",
    type: "big_number",
    query: { measures: [M("npsScore")] },
    layout: { x: 0, y: 0, w: 4, h: 4 },
  },
  {
    name: "Comments per Topic",
    type: "bar",
    query: { measures: [M("count")], dimensions: [M("topic")] },
    config: { barOrientation: "horizontal" },
    layout: { x: 4, y: 0, w: 8, h: 8 },
  },
  {
    name: "What moves the NPS",
    type: "key_drivers",
    query: { measures: [M("npsScore")], dimensions: [M("responseTopic")] },
    config: { minimumAnswers: 5 },
    layout: { x: 0, y: 8, w: 6, h: 10 },
  },
  {
    name: "What people wrote",
    type: "response_table",
    query: {
      columns: [
        { id: "nps", type: "answer", answerType: "nps", questionIds: ["nps"], label: "NPS" },
        { id: "comment", type: "answer", answerType: "text", questionIds: ["comment"], label: "Comment" },
      ],
    },
    layout: { x: 0, y: 18, w: 12, h: 20 },
  },
];

/** An owner's dashboard on a dataset of its own, whose viewers see the Region their attribute names. */
const seed = async (browser: Browser): Promise<DashboardSetup> => {
  const context = await browser.newContext();
  try {
    const setup = await setupDashboard(createUsersFixture(await context.newPage(), test.info()));
    const { feedbackDirectoryId, workspaceId, organizationId, dashboardId, owner } = setup;
    await createHubRecords(records(feedbackDirectoryId));
    const submissions = Array.from({ length: RESPONSES }, (_, s) => s);
    const about = (topic: string) => submissions.filter((s) => topicOf(s) === topic).map(responseId);
    await createHubTopics(feedbackDirectoryId, {
      Pricing: about("Pricing"),
      Booking: about("Booking"),
      Support: about("Support"),
    });

    const page = await prisma.dashboardPage.findFirstOrThrow({ where: { dashboardId } });
    await prisma.dashboardWidget.deleteMany({ where: { dashboardId } });
    for (const [order, { layout, name, type, query, config = {} }] of CHARTS.entries()) {
      const chart = await prisma.chart.create({
        data: {
          name,
          type: type as "bar",
          query,
          config,
          workspaceId,
          feedbackDirectoryId,
          createdBy: owner.id,
        },
      });
      await prisma.dashboardWidget.create({
        data: { dashboardId, pageId: page.id, chartId: chart.id, layout, order },
      });
    }

    const key = await prisma.memberAttributeKey.create({
      data: { organizationId, key: "region", label: "Region" },
    });
    await prisma.feedbackDirectoryViewerCondition.create({
      data: { feedbackDirectoryId, field: "ed:Region", attributeKeyId: key.id },
    });
    return setup;
  } finally {
    await context.close();
  }
};

/** A Dashboard Viewer of the seeded dashboard who sees the North. */
const addNorthernViewer = async (
  users: Parameters<typeof addDashboardViewer>[0],
  setup: DashboardSetup
): ReturnType<typeof addDashboardViewer> => {
  const viewer = await addDashboardViewer(users, setup);
  const { id: attributeKeyId } = await prisma.memberAttributeKey.findFirstOrThrow({
    where: { organizationId: setup.organizationId },
  });
  await prisma.memberAttributeValue.create({
    data: {
      attributeKeyId,
      userId: viewer.id,
      organizationId: setup.organizationId,
      value: "North",
      normalizedValue: "north",
    },
  });
  return viewer;
};

const widget = (page: Page, chartName: string) =>
  page
    .locator(".react-grid-item")
    .filter({ has: page.getByRole("heading", { name: chartName, exact: true }) });
/** A tile below the fold reads its data once it is scrolled to. */
const scrolledTo = async (page: Page, chartName: string) => {
  const tile = widget(page, chartName);
  await tile.scrollIntoViewIfNeeded();
  // Cube compiles a model for a new dataset on its first read, which can take ten seconds.
  await expect(tile.locator(".animate-spin")).toHaveCount(0, { timeout: 30_000 });
  return tile;
};
const topicButton = (page: Page, chartName: string, topic: string) =>
  widget(page, chartName)
    .getByRole("button", { name: new RegExp(topic) })
    .first();

test.describe("Topic charts @hub-cube", () => {
  test.describe.configure({ mode: "serial" });

  let seeded: DashboardSetup | undefined;
  let reachable = false;

  test.beforeAll(async ({ browser }) => {
    reachable = await isHubAndCubeReachable();
    if (!reachable) return;
    test.setTimeout(3 * 60 * 1000);
    seeded = await seed(browser);
  });

  test.afterAll(async () => {
    if (!seeded) return;
    await deleteHubTopics(seeded.feedbackDirectoryId);
    await deleteHubTenant(seeded.feedbackDirectoryId);
  });

  test.beforeEach(({}, testInfo) => {
    testInfo.skip(
      !reachable,
      "Needs Formbricks Hub and Cube (HUB_API_URL, CUBEJS_API_URL); CI starts neither."
    );
  });

  test("a click on a Topic filters the scores, and another click clears it", async ({ page }) => {
    const s = seeded!;
    await loginOn(page, s.owner.id);
    await page.goto(dashboardUrl(s.workspaceId, s.dashboardId));
    // 20 promoters, 10 passives, 10 detractors.
    await expect(widget(page, "NPS")).toContainText("25");
    await expect(widget(page, "NPS")).toContainText("40 records");
    // Without Pricing the NPS is 66.7, without Booking -50, without Support 33.3.
    const drivers = await scrolledTo(page, "What moves the NPS");
    await expect(drivers).toContainText("−41.7 pts", { timeout: 30_000 });
    await expect(drivers).toContainText("+75.0 pts");
    await expect(drivers).toContainText("−8.3 pts");

    await topicButton(page, "Comments per Topic", "Pricing").click();
    await expect(filterChips(page)).toContainText("Response topic is");
    await expect(widget(page, "NPS")).toContainText("−100", { timeout: 30_000 });
    // Key drivers compares every Topic, so it highlights the pick instead of being filtered by it.
    await expect(drivers).toContainText("highlights your pick");
    await expect(drivers).toContainText("+75.0 pts");

    await topicButton(page, "Comments per Topic", "Pricing").click();
    await expect(filterChips(page)).toHaveCount(0);
    await expect(widget(page, "NPS")).toContainText("40 records");
  });

  test("a Response table sorts and loads more, and a viewer gets only their rows", async ({
    page,
    users,
    browser,
  }) => {
    const s = seeded!;
    await loginOn(page, s.owner.id);
    await page.goto(dashboardUrl(s.workspaceId, s.dashboardId));
    const table = await scrolledTo(page, "What people wrote");
    const firstRow = table.getByRole("row").nth(1);
    // The newest response first, 25 at a time below the header.
    await expect(firstRow).toContainText("Comment 39 on Support");
    await expect(table.getByRole("row")).toHaveCount(26);
    await expect(table).toContainText("25 of 40 responses");
    await table.getByRole("button", { name: "Load more" }).click();
    await expect(table.getByRole("row")).toHaveCount(RESPONSES + 1);
    await expect(table.getByRole("button", { name: "Load more" })).toHaveCount(0);
    await expect(table).toContainText("40 responses");

    await table.getByRole("button", { name: /NPS/ }).click();
    await expect(firstRow).toContainText(/on (Pricing|Booking)/);

    const viewerContext = await browser.newContext();
    try {
      const viewer = await addNorthernViewer(users, s);
      const viewerPage = await viewerContext.newPage();
      await loginOn(viewerPage, viewer.id);
      await viewerPage.goto(dashboardUrl(s.workspaceId, s.dashboardId));
      const theirs = await scrolledTo(viewerPage, "What people wrote");
      await expect(theirs.getByRole("row").nth(1)).toContainText("Comment 9 on Booking");
      await expect(theirs.getByRole("row")).toHaveCount(11);
    } finally {
      await viewerContext.close();
    }
  });

  test("anyone who can open the dashboard downloads it as Excel", async ({ page, users }) => {
    const s = seeded!;
    const viewer = await addNorthernViewer(users, s);
    await viewer.login();
    await page.goto(dashboardUrl(s.workspaceId, s.dashboardId));
    await expect(widget(page, "NPS")).toContainText("10 records");

    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download data" }).click();
    expect((await download).suggestedFilename()).toMatch(/^Field force .*\.xlsx$/);
    await expect(page.getByText(/Downloading “Field force .*\.xlsx”/)).toBeVisible();
  });
});
