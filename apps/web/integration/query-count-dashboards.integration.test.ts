import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { getV3DashboardChartData } from "@/app/api/v3/dashboards/lib/chart-data-operations";
import { exportV3Dashboard } from "@/app/api/v3/dashboards/lib/export-operations";
import { getV3Dashboard } from "@/app/api/v3/dashboards/lib/operations";
import { ZV3DashboardChartDataQuery, ZV3DashboardExportQuery } from "@/app/api/v3/dashboards/lib/schemas";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { cubeFake, resetCubeFake } from "@/integration/cube-fake";
import { createTestDashboard, createTestWidget } from "@/integration/dashboard-rows";
import { type TDashboardsFixture, seedDashboardsFixture, sessionOf } from "@/integration/dashboards-fixture";
import {
  countQueries,
  countQueriesCold,
  describeStatements,
  expectFlatQueryCount,
  freezeMonotonicClock,
} from "@/integration/query-count";
import { getIssuedAuthorizationCheckCount, withAuthorizationSurface } from "@/lib/authorization/context";
import * as resourceList from "@/lib/authorization/resource-list";

freezeMonotonicClock();

/**
 * Dashboards (ENG-3802), in four parts: the dashboard read must not grow with its charts; one widget's
 * chart data keeps a fixed, commented budget; an Excel download adds no more per chart than a widget read
 * with cached decisions; and a Dashboard Viewer checks all pages of
 * a chart in one batch, keeping both authorization checks and queries flat.
 */

vi.mock("@cubejs-client/core", async (importOriginal) =>
  (await import("@/integration/cube-fake")).fakeCubeModule(await importOriginal())
);

vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsDashboardsEnabled: vi.fn(async () => true),
  getIsDashboardViewerRoleEnabled: vi.fn(async () => true),
  getAccessControlPermission: vi.fn(async () => true),
  getIsFeedbackDirectoriesEnabled: vi.fn(async () => true),
}));

let fixture: TDashboardsFixture;
let viewer = "";

const ctx = (userId: string, instance = "/api/v3/dashboards") => ({
  authentication: sessionOf(userId),
  requestId: "query-count",
  instance,
});

const createChart = async (name: string): Promise<string> =>
  (
    await prisma.chart.create({
      data: {
        name,
        type: "bar",
        workspaceId: fixture.workspaceId,
        feedbackDirectoryId: fixture.datasetId,
        query: { measures: ["FeedbackRecords.count"] },
        config: {},
      },
      select: { id: true },
    })
  ).id;

/** A dashboard with `charts` charts, each a widget on its first page. */
const seedDashboard = async (name: string, charts: number): Promise<{ id: string; chartIds: string[] }> => {
  const dashboard = await createTestDashboard({
    data: { name, workspaceId: fixture.workspaceId, createdBy: fixture.users.owner },
  });
  const chartIds: string[] = [];
  for (let index = 0; index < charts; index++) {
    const chartId = await createChart(`${name} chart ${index}`);
    await createTestWidget({
      data: { dashboardId: dashboard.id, chartId, layout: { x: 0, y: index, w: 4, h: 3 }, order: index },
    });
    chartIds.push(chartId);
  }
  return { id: dashboard.id, chartIds };
};

/** A dashboard with one chart placed on `pages` pages, so a read of its data checks every one of them. */
const seedChartOnPages = async (name: string, pages: number): Promise<{ id: string; chartId: string }> => {
  const dashboard = await createTestDashboard({
    data: { name, workspaceId: fixture.workspaceId, createdBy: fixture.users.owner },
  });
  const chartId = await createChart(`${name} chart`);
  const pageIds = [dashboard.pages[0].id];
  for (let order = 1; order < pages; order++) {
    pageIds.push(
      (
        await prisma.dashboardPage.create({
          data: { dashboardId: dashboard.id, name: `Page ${order}`, order },
        })
      ).id
    );
  }
  for (const pageId of pageIds) {
    await createTestWidget({
      data: { dashboardId: dashboard.id, chartId, pageId, layout: { x: 0, y: 0, w: 4, h: 3 } },
    });
  }
  return { id: dashboard.id, chartId };
};

const readDashboard = async (userId: string, dashboardId: string) => {
  const response = await getV3Dashboard({ dashboardId, ...ctx(userId) });
  return {
    status: response.status,
    body: (await response.json()) as { data: { widgets: { chartId: string | null }[] } },
  };
};

const readChartData = async (userId: string, dashboardId: string, chartId: string) => {
  const response = await getV3DashboardChartData({
    dashboardId,
    chartId,
    query: ZV3DashboardChartDataQuery.parse({}),
    ...ctx(userId, "/api/v3/dashboards/charts/data"),
  });
  return { status: response.status, body: (await response.json()) as { data: { rows: unknown[] } } };
};

beforeAll(async () => {
  fixture = await seedDashboardsFixture();
  // A Dashboard Viewer whose team reads the fixture's workspace.
  const user = await prisma.user.create({ data: { email: "viewer@query-count.test", name: "viewer" } });
  await prisma.membership.create({
    data: {
      accepted: true,
      organizationId: fixture.organizationId,
      role: "dashboard_viewer",
      userId: user.id,
    },
  });
  const team = await prisma.team.create({
    data: { name: "Viewers", organizationId: fixture.organizationId },
  });
  await prisma.teamUser.create({ data: { role: "contributor", teamId: team.id, userId: user.id } });
  await prisma.workspaceTeam.create({
    data: { workspaceId: fixture.workspaceId, teamId: team.id, permission: "read" },
  });
  viewer = user.id;
  await synchronizeAuthzedIntegrationFixture();
}, 120_000);

beforeEach(() => {
  resetCubeFake();
  cubeFake.rows = [{ "FeedbackRecords.count": 7 }];
});

describe("dashboard read query count", () => {
  test("is the same for 2 and 20 charts", async () => {
    const small = await seedDashboard("Two charts", 2);
    const large = await seedDashboard("Twenty charts", 20);
    await synchronizeAuthzedIntegrationFixture();

    const two = await countQueriesCold(() => readDashboard(fixture.users.owner, small.id));
    const twenty = await countQueriesCold(() => readDashboard(fixture.users.owner, large.id));

    expect(two.result.status).toBe(200);
    expect(twenty.result.status).toBe(200);
    expect(two.result.body.data.widgets.map(({ chartId }) => chartId)).toEqual(small.chartIds);
    expect(twenty.result.body.data.widgets.map(({ chartId }) => chartId)).toEqual(large.chartIds);
    expectFlatQueryCount("dashboard read", ["two", two], ["twenty", twenty]);
  });
});

describe("dashboard chart data query count", () => {
  /**
   * One widget's data, read cold by the owner, by table:
   *   3  Dashboard, its widgets of this chart, the chart
   *   6  Organization ×3 and OrganizationBilling ×3: the plan and entitlement reads, each read again by the
   *      gate that needs it rather than shared
   *   5  the caller: User (active) ×2, Membership, Workspace (organization) ×2
   *   4  the workspace as the app serves it: Workspace, its languages, the organization's branding, its
   *      brand kit
   *   1  the AuthZed projection freshness guard
   *   3  the chart's Feedback Dataset: its assignment to the workspace, the dataset, its workspace
   * Cube is faked at its client (`cube-fake.ts`), so the query itself costs no statement here.
   *
   * TODO(ENG-8356): Organization and OrganizationBilling are read three times each, User and Workspace
   * twice. Once each is read once per request, lower this to the new count.
   */
  const COLD_BUDGET = 22;

  /**
   * The same read within the decision TTL (`read-decision-cache.ts`): the dashboard, workspace and dataset
   * decisions come from Valkey, so only the dashboard row (3) and the plan reads that run before the cache
   * is asked (Organization ×2, OrganizationBilling ×2) remain. The 15 statements between the two budgets
   * are the authorization reads the cache exists to spare.
   *
   * TODO(ENG-8356): the plan reads are two each here; once per request, lower this too.
   */
  const WARM_BUDGET = 7;

  test("keeps a fixed budget per widget, and the decision cache spares the authorization reads", async () => {
    const dashboard = await seedDashboard("One chart", 1);
    await synchronizeAuthzedIntegrationFixture();
    const read = () => readChartData(fixture.users.owner, dashboard.id, dashboard.chartIds[0]);

    const cold = await countQueriesCold(read);
    // Straight after, within the decision TTL: the cached decisions answer.
    const warm = await countQueries(read);

    expect(cold.result.status).toBe(200);
    expect(cold.result.body.data.rows).toHaveLength(1);
    expect(warm.result.body.data.rows).toHaveLength(1);
    expect(cold.count, describeStatements(cold.statements)).toBe(COLD_BUDGET);
    expect(warm.count, describeStatements(warm.statements)).toBe(WARM_BUDGET);
    expect(warm.statements.some((sql) => sql.includes('"public"."Membership"'))).toBe(false);
  });
});

describe("dashboard export query count", () => {
  /**
   * What a widget read costs once its decisions are cached: the export's charts share one dashboard's. A
   * ceiling, not a count: charts are read several at a time, and those share some of their reads.
   */
  const MAX_PER_CHART = 7;

  test("adds at most a cached widget read per chart", async () => {
    const small = await seedDashboard("Export of 6", 6);
    const large = await seedDashboard("Export of 16", 16);
    await synchronizeAuthzedIntegrationFixture();
    const download = (dashboardId: string) =>
      countQueriesCold(async () => {
        const response = await exportV3Dashboard({
          dashboardId,
          query: ZV3DashboardExportQuery.parse({}),
          signal: new AbortController().signal,
          ...ctx(fixture.users.owner, "/api/v3/dashboards/export"),
        });
        return { status: response.status, bytes: (await response.arrayBuffer()).byteLength };
      });

    const six = await download(small.id);
    const sixteen = await download(large.id);

    expect(six.result.status).toBe(200);
    expect(sixteen.result.status).toBe(200);
    expect(sixteen.result.bytes).toBeGreaterThan(six.result.bytes);
    expect((sixteen.count - six.count) / 10, describeStatements(sixteen.statements)).toBeLessThanOrEqual(
      MAX_PER_CHART
    );
  });
});

describe("Dashboard Viewer authorization checks per widget read", () => {
  /** One widget's data read by the viewer, cold, inside an authorization surface that counts checks. */
  const checksFor = async (dashboardId: string, chartId: string) => {
    const measured = await countQueriesCold(() =>
      withAuthorizationSurface("api_v3", async () => {
        using pageChecks = vi.spyOn(resourceList, "filterReadableDashboardPageIds");
        const result = await readChartData(viewer, dashboardId, chartId);
        const checks = getIssuedAuthorizationCheckCount();
        if (checks === null) throw new Error("the read ran outside an authorization surface");
        const pageBatches = pageChecks.mock.calls.map(([, ids]) => ids.length);
        return { status: result.status, rows: result.body.data.rows, checks, pageBatches };
      })
    );
    return { ...measured.result, statements: measured.count };
  };

  test("checks one or four pages in one SpiceDB batch with the same query count", async () => {
    const onePage = await seedChartOnPages("One page", 1);
    const fourPages = await seedChartOnPages("Four pages", 4);
    await synchronizeAuthzedIntegrationFixture();

    const one = await checksFor(onePage.id, onePage.chartId);
    const four = await checksFor(fourPages.id, fourPages.chartId);

    expect(one.status).toBe(200);
    expect(four.status).toBe(200);
    expect(one.rows).toHaveLength(1);
    expect(four.rows).toHaveLength(1);
    expect(one.pageBatches).toEqual([1]);
    expect(four.pageBatches).toEqual([4]);
    expect(one.checks).toBeGreaterThan(0);
    expect(four.checks).toBe(one.checks);
    expect(one.statements).toBeGreaterThan(0);
    expect(four.statements).toBe(one.statements);
  });
});
