import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { getV3DashboardChartData } from "@/app/api/v3/dashboards/lib/chart-data-operations";
import { listV3DashboardFilterValues } from "@/app/api/v3/dashboards/lib/filter-values-operations";
import { getV3Dashboard, listV3Dashboards } from "@/app/api/v3/dashboards/lib/operations";
import {
  ZV3DashboardChartDataQuery,
  ZV3DashboardFilterValuesQuery,
  ZV3DashboardListQuery,
} from "@/app/api/v3/dashboards/lib/schemas";
import { getV3DashboardWidget } from "@/app/api/v3/dashboards/lib/widget-operations";
import { removeKnowledgeGraphRelationshipsForPreviousSchema } from "@/integration/authzed";
import { createTestDashboard, createTestWidget } from "@/integration/dashboard-rows";
import { type TDashboardsFixture, seedDashboardsFixture, sessionOf } from "@/integration/dashboards-fixture";
import { getAuthzedClient } from "@/lib/authzed/client";
import { reconcileOrganizationMembership } from "@/lib/authzed/organization-membership";

/**
 * S2 (ADR-0025, D3): between deploying this release and applying its AuthZed schema, SpiceDB still holds
 * the 6.1 schema, which has no `dashboard_read` permission and no `dashboard_viewer` relation. Owners and
 * members must read dashboards, widgets, chart data and filter value lists exactly as before; only the
 * Dashboard viewer may depend on the new schema. This suite writes the 6.1 schema
 * (`integration/fixtures/authzed-schema-6.1.zed`, the schema of tag 6.1.3) into the harness's SpiceDB, runs
 * the dashboard-bound reads, and restores the release's schema afterwards.
 */

vi.mock("@cubejs-client/core", async (importOriginal) =>
  (await import("@/integration/cube-fake")).fakeCubeModule(await importOriginal())
);
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsDashboardsEnabled: vi.fn().mockResolvedValue(true),
  getAccessControlPermission: vi.fn().mockResolvedValue(true),
  getIsDashboardViewerRoleEnabled: vi.fn().mockResolvedValue(true),
}));

const FILTER_ID = "clfi000000000000000000001";
const PREVIOUS_SCHEMA_URL = new URL(
  "../../../../../integration/fixtures/authzed-schema-6.1.zed",
  import.meta.url
);
const RELEASE_SCHEMA_URL = new URL("../../../../../../../authzed/schema.zed", import.meta.url);

let fixture: TDashboardsFixture;
const ids = { chart: "", dashboard: "", widget: "", viewer: "" };

const ctx = (userId: string) => ({ authentication: sessionOf(userId), requestId: "req", instance: "/i" });

beforeAll(async () => {
  // Seeds PostgreSQL and converges SpiceDB on the release schema, pruning what earlier suites left —
  // including every `dashboard_viewer` relationship, without which the 6.1 schema could not be written.
  fixture = await seedDashboardsFixture();

  ids.chart = (
    await prisma.chart.create({
      data: {
        name: "Responses",
        type: "bar",
        workspaceId: fixture.workspaceId,
        feedbackDirectoryId: fixture.datasetId,
        query: { measures: ["FeedbackRecords.count"] },
        config: {},
      },
    })
  ).id;
  ids.dashboard = (
    await createTestDashboard({
      data: {
        name: "Board",
        workspaceId: fixture.workspaceId,
        createdBy: fixture.users.owner,
        filters: [
          {
            id: FILTER_ID,
            field: "FeedbackRecords.sourceName",
            operator: "equals",
            label: "Source",
            values: ["Web"],
          },
        ],
      },
    })
  ).id;
  ids.widget = (
    await createTestWidget({
      data: { dashboardId: ids.dashboard, chartId: ids.chart, layout: { x: 0, y: 0, w: 4, h: 3 }, order: 0 },
    })
  ).id;

  await removeKnowledgeGraphRelationshipsForPreviousSchema();
  // The 6.1 schema has no `brand_kit` definition, and SpiceDB refuses to drop a definition that still
  // holds relationships. Every organization has a brand kit (ADR-0067), so its projection goes first;
  // the next suite's reconciliation projects it again.
  const kits = await prisma.brandKit.findMany({ select: { id: true } });
  await Promise.all(
    kits.map(({ id }) =>
      getAuthzedClient().deleteRelationships({ resourceId: id, resourceType: "brand_kit" })
    )
  );

  await getAuthzedClient().writeSchema(await readFile(PREVIOUS_SCHEMA_URL, "utf8"));

  // A viewer the 6.1 graph cannot hold: in PostgreSQL only, as right after the release's migration.
  const viewer = await prisma.user.create({ data: { email: "viewer@previous-schema.test", name: "V" } });
  ids.viewer = viewer.id;
  await prisma.membership.create({
    data: {
      accepted: true,
      organizationId: fixture.organizationId,
      role: "dashboard_viewer",
      userId: viewer.id,
    },
  });
}, 120_000);

afterAll(async () => {
  await getAuthzedClient().writeSchema(await readFile(RELEASE_SCHEMA_URL, "utf8"));
}, 60_000);

const reads = (userId: string) => ({
  list: () =>
    listV3Dashboards({
      query: ZV3DashboardListQuery.parse({ workspaceId: fixture.workspaceId }),
      ...ctx(userId),
    }),
  get: () => getV3Dashboard({ dashboardId: ids.dashboard, ...ctx(userId) }),
  widget: () => getV3DashboardWidget({ dashboardId: ids.dashboard, widgetId: ids.widget, ...ctx(userId) }),
  chartData: () =>
    getV3DashboardChartData({
      dashboardId: ids.dashboard,
      chartId: ids.chart,
      query: ZV3DashboardChartDataQuery.parse({}),
      ...ctx(userId),
    }),
  filterValues: () =>
    listV3DashboardFilterValues({
      dashboardId: ids.dashboard,
      filterId: "f1",
      query: ZV3DashboardFilterValuesQuery.parse({ "filter[f1]": "equals:FeedbackRecords.sourceName" }),
      ...ctx(userId),
    }),
});

describe("on the 6.1 AuthZed schema, before the release's schema is applied (S2)", () => {
  test.each([
    ["an owner", () => fixture.users.owner],
    ["a read & write member", () => fixture.users.editor],
    ["a read member", () => fixture.users.viewer],
  ])("%s reads dashboards, widgets, chart data and filter values as before", async (_label, user) => {
    const read = reads(user());
    for (const [name, call] of Object.entries(read)) {
      const response = await call();
      expect(response.status, `${name}: ${await response.clone().text()}`).toBe(200);
    }
  });

  test("a member without a grant is refused with the plain 403, never a 5xx", async () => {
    const read = reads(fixture.users.outsider);
    for (const [name, call] of Object.entries(read)) {
      expect((await call()).status, name).toBe(403);
    }
  });

  // ADR-0025: the 6.1 schema has no `dashboard_read`. SpiceDB answers the unknown permission with an error,
  // which the evaluator reads as a denial, so the viewer gets the same clean 403 as no grant, never a 5xx.
  test("only a Dashboard viewer is refused until the schema is applied, with the plain 403", async () => {
    const read = reads(ids.viewer);
    for (const [name, call] of Object.entries(read)) {
      const response = await call();
      expect(response.status, `${name}: ${await response.clone().text()}`).toBe(403);
    }
  });
});

describe("membership projection on the 6.1 AuthZed schema (S2)", () => {
  /** The organization relations SpiceDB holds for a user, read straight from the graph. */
  const relationsOf = async (userId: string) =>
    (
      await getAuthzedClient().readRelationships({
        filter: {
          resourceType: "organization",
          resourceId: fixture.organizationId,
          subject: { objectType: "user", objectId: userId },
        },
        limit: 10,
      })
    ).relationships.map(({ relation }) => relation);

  // WriteRelationships is atomic: one update naming the unknown `dashboard_viewer` relation would refuse
  // the whole batch. The projector writes it apart, so every other role still lands.
  test("a new member, a promotion and a removal still project", async () => {
    const user = await prisma.user.create({ data: { email: "member@previous-schema.test", name: "M" } });
    await prisma.membership.create({
      data: { accepted: true, organizationId: fixture.organizationId, role: "member", userId: user.id },
    });
    await expect(reconcileOrganizationMembership(fixture.organizationId, user.id)).resolves.toMatchObject({
      status: "projected",
    });
    expect(await relationsOf(user.id)).toEqual(["member"]);

    await prisma.membership.update({
      where: { userId_organizationId: { organizationId: fixture.organizationId, userId: user.id } },
      data: { role: "owner" },
    });
    await expect(reconcileOrganizationMembership(fixture.organizationId, user.id)).resolves.toMatchObject({
      status: "projected",
    });
    expect(await relationsOf(user.id)).toEqual(["owner"]);

    await prisma.membership.delete({
      where: { userId_organizationId: { organizationId: fixture.organizationId, userId: user.id } },
    });
    await expect(reconcileOrganizationMembership(fixture.organizationId, user.id)).resolves.toMatchObject({
      status: "projected",
    });
    expect(await relationsOf(user.id)).toEqual([]);
  });

  test("a Dashboard viewer projects without error, and holds no relation until the schema is applied", async () => {
    await expect(reconcileOrganizationMembership(fixture.organizationId, ids.viewer)).resolves.toMatchObject({
      status: "projected",
    });
    expect(await relationsOf(ids.viewer)).toEqual([]);
  });
});
