import {
  addViewer,
  ctx,
  entitlement,
  fixture,
  ids,
} from "./__mocks__/dashboard-viewer-access-integration-setup";
import { beforeAll, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { getV3ChartData, previewV3Chart } from "@/app/api/v3/charts/lib/data-operations";
import { listV3ChartFieldValues } from "@/app/api/v3/charts/lib/field-operations";
import {
  ZV3ChartDataQuery,
  ZV3ChartFieldValuesQuery,
  ZV3ChartPreviewBody,
} from "@/app/api/v3/charts/lib/schemas";
import { getV3DashboardChartData } from "@/app/api/v3/dashboards/lib/chart-data-operations";
import { getV3Dashboard, listV3Dashboards } from "@/app/api/v3/dashboards/lib/operations";
import { ZV3DashboardChartDataQuery, ZV3DashboardListQuery } from "@/app/api/v3/dashboards/lib/schemas";
import { getV3Survey } from "@/app/api/v3/surveys/lib/operations";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { cubeFake } from "@/integration/cube-fake";
import { createTestDashboard, createTestWidget } from "@/integration/dashboard-rows";
import { can } from "@/lib/authorization";
import { getWorkspaceMembers } from "@/lib/workspace/service";
import { getDashboardsUnavailable } from "@/modules/ee/analysis/dashboards/lib/dashboards-unavailable";
import { replaceTeamDashboardLimits } from "@/modules/ee/dashboard-access/lib/team-dashboard-limits";
import { updateMembership } from "@/modules/ee/role-management/lib/membership";
import {
  getDashboardViewerHomePath,
  getDashboardViewerWorkspaceState,
  listDashboardViewerOrganizations,
  listDashboardViewerWorkspaces,
} from "./dashboard-viewer-access";

describe("the free-form chart routes answer a viewer exactly as a member without access", () => {
  test.each([
    [
      "POST /charts/preview",
      (userId: string) =>
        previewV3Chart({
          body: ZV3ChartPreviewBody.parse({
            workspaceId: fixture.workspaceId,
            datasetId: fixture.datasetId,
            type: "bar",
            query: { measures: ["FeedbackRecords.count"] },
          }),
          ...ctx(userId, "/api/v3/charts/preview"),
        }),
    ],
    [
      "GET /charts/fields/{field}/values",
      (userId: string) =>
        listV3ChartFieldValues({
          field: "sourceName",
          query: ZV3ChartFieldValuesQuery.parse({
            workspaceId: fixture.workspaceId,
            datasetId: fixture.datasetId,
          }),
          ...ctx(userId, "/api/v3/charts/fields/values"),
        }),
    ],
    [
      "GET /charts/{id}/data",
      (userId: string) =>
        getV3ChartData({
          chartId: ids.chart,
          query: ZV3ChartDataQuery.parse({}),
          ...ctx(userId, "/api/v3/charts/data"),
        }),
    ],
  ] as const)("%s", async (_route, call) => {
    const asViewer = await call(ids.viewer);
    const asOutsider = await call(fixture.users.outsider);
    const strip = (body: Record<string, unknown>) => ({ ...body, requestId: undefined });

    expect(asViewer.status).toBe(403);
    expect(strip(await asViewer.json())).toEqual(strip(await asOutsider.json()));
  });
});

describe("role changes are projected at once", () => {
  test("a Member made a viewer trades the member relation for dashboard_viewer, and loses every raw read", async () => {
    await expect(
      can({ type: "user", id: ids.demoted }, "workspace.read", { type: "workspace", id: fixture.workspaceId })
    ).resolves.toBe(true);

    await updateMembership(ids.demoted, fixture.organizationId, { role: "dashboard_viewer" }, ids.demoted);

    await expect(
      can({ type: "user", id: ids.demoted }, "organization.read", {
        type: "organization",
        id: fixture.organizationId,
      })
    ).resolves.toBe(false);
    await expect(
      can({ type: "user", id: ids.demoted }, "workspace.read", { type: "workspace", id: fixture.workspaceId })
    ).resolves.toBe(false);
    await expect(
      can({ type: "user", id: ids.demoted }, "workspace.dashboard_read", {
        type: "workspace",
        id: fixture.workspaceId,
      })
    ).resolves.toBe(true);
    expect((await getV3Survey({ surveyId: ids.survey, ...ctx(ids.demoted) })).status).toBe(403);
    expect((await getV3Dashboard({ dashboardId: ids.dashboard, ...ctx(ids.demoted) })).status).toBe(200);
  });

  test("a viewer changed back to Member gets the member relation back", async () => {
    await updateMembership(ids.promoted, fixture.organizationId, { role: "member" }, ids.promoted);

    await expect(
      can({ type: "user", id: ids.promoted }, "workspace.read", {
        type: "workspace",
        id: fixture.workspaceId,
      })
    ).resolves.toBe(true);
    await expect(getDashboardViewerWorkspaceState(ids.promoted, fixture.workspaceId)).resolves.toBe("none");
  });
});

describe("what the pages decide for a viewer (ENG-6902)", () => {
  test("a granted workspace is granted; a lapsed plan is lapsed, not none; anything else is none", async () => {
    await expect(getDashboardViewerWorkspaceState(ids.viewer, fixture.workspaceId)).resolves.toBe("granted");
    await expect(getDashboardViewerWorkspaceState(ids.viewer, fixture.otherWorkspaceId)).resolves.toBe(
      "none"
    );
    await expect(getDashboardViewerWorkspaceState(fixture.users.viewer, fixture.workspaceId)).resolves.toBe(
      "none"
    );

    entitlement.viewerRole = false;
    await expect(getDashboardViewerWorkspaceState(ids.viewer, fixture.workspaceId)).resolves.toBe("lapsed");
  });

  test("lands on the last-used granted workspace, else the first, else the unavailable page", async () => {
    await expect(
      getDashboardViewerHomePath(ids.viewer, fixture.organizationId, ids.emptyDashboardWorkspace)
    ).resolves.toBe(`/workspaces/${ids.emptyDashboardWorkspace}/dashboards`);
    // A remembered workspace the viewer may not read is ignored.
    const fallback = await getDashboardViewerHomePath(
      ids.viewer,
      fixture.organizationId,
      fixture.otherWorkspaceId
    );
    expect([
      `/workspaces/${fixture.workspaceId}/dashboards`,
      `/workspaces/${ids.emptyDashboardWorkspace}/dashboards`,
    ]).toContain(fallback);
    await expect(getDashboardViewerHomePath(ids.ungrantedViewer, fixture.organizationId)).resolves.toBe(
      `/organizations/${fixture.organizationId}/dashboards-unavailable`
    );

    entitlement.viewerRole = false;
    await expect(getDashboardViewerHomePath(ids.viewer, fixture.organizationId)).resolves.toBe(
      `/organizations/${fixture.organizationId}/dashboards-unavailable`
    );
  });

  test("a viewer with no team grant is shown the no-dashboards page, and kept off a dashboard", async () => {
    // The role is enabled, so the page explains the missing grant ("No dashboards shared with you yet")
    // rather than a lapsed plan, and does not send the viewer on to a workspace it cannot read.
    await expect(
      getDashboardsUnavailable(ids.ungrantedViewer, fixture.organizationId)
    ).resolves.toMatchObject({
      kind: "show",
      isRoleEnabled: true,
    });
    // A direct link to a dashboard decides the same way as the list: no grant, no dashboard.
    await expect(getDashboardViewerWorkspaceState(ids.ungrantedViewer, fixture.workspaceId)).resolves.toBe(
      "none"
    );
    // The positive control: a granted viewer reaching the same page is sent on to its dashboards.
    await expect(getDashboardsUnavailable(ids.viewer, fixture.organizationId)).resolves.toMatchObject({
      kind: "redirect",
    });
  });

  test("lists the organizations a user is a viewer of, entitled or not", async () => {
    entitlement.viewerRole = false;
    const organizations = await listDashboardViewerOrganizations(ids.viewer);
    expect(organizations.map(({ id }) => id)).toEqual([fixture.organizationId]);
    await expect(listDashboardViewerOrganizations(fixture.users.owner)).resolves.toEqual([]);
  });

  test("a viewer is never a workflow email recipient for the workspace", async () => {
    const recipients = await getWorkspaceMembers(fixture.workspaceId);
    const emails = recipients.map(({ email }) => email);

    expect(emails).toContain("viewer@dashboards.test");
    expect(emails).not.toContain("viewer@viewer.test");
    expect(emails).not.toContain("manage-viewer@viewer.test");
  });
});

describe("entitlement lapse", () => {
  test("Access Control lapsing locks the viewer out without changing the role", async () => {
    entitlement.viewerRole = false;

    expect((await getV3Dashboard({ dashboardId: ids.dashboard, ...ctx(ids.viewer) })).status).toBe(403);
    await expect(listDashboardViewerWorkspaces(ids.viewer, fixture.organizationId)).resolves.toEqual([]);
    const membership = await prisma.membership.findUniqueOrThrow({
      where: { userId_organizationId: { userId: ids.viewer, organizationId: fixture.organizationId } },
    });
    expect(membership.role).toBe("dashboard_viewer");
  });

  test("Dashboards lapsing locks the viewer out too", async () => {
    entitlement.dashboards = false;

    expect((await getV3Dashboard({ dashboardId: ids.dashboard, ...ctx(ids.viewer) })).status).toBe(403);
  });
});

describe("team dashboard limits, page team limits and Dashboard Viewer access (ENG-7472, ENG-7478, ENG-7484)", () => {
  const limited = {
    leftOutWorkspace: "",
    viewer: "",
    team: "",
    allowed: "",
    openPage: "",
    closedPage: "",
    openChart: "",
    closedChart: "",
  };

  beforeAll(async () => {
    limited.viewer = await addViewer("limited-viewer", fixture.organizationId, [
      { workspaceId: fixture.workspaceId, permission: "read" },
    ]);
    limited.team = (
      await prisma.teamUser.findFirstOrThrow({ where: { userId: limited.viewer }, select: { teamId: true } })
    ).teamId;
    const otherTeam = await prisma.team.create({
      data: { name: "Other team", organizationId: fixture.organizationId },
    });
    const allowed = await createTestDashboard({
      data: { name: "Allowed", workspaceId: fixture.workspaceId, createdBy: fixture.users.owner },
    });
    limited.allowed = allowed.id;
    limited.openPage = allowed.pages[0].id;
    limited.closedPage = (
      await prisma.dashboardPage.create({ data: { dashboardId: allowed.id, name: "Closed", order: 1 } })
    ).id;
    const chartOn = async (name: string, pageId: string) => {
      const chart = await prisma.chart.create({
        data: {
          name,
          type: "bar",
          workspaceId: fixture.workspaceId,
          feedbackDirectoryId: fixture.datasetId,
          query: { measures: ["FeedbackRecords.count"] },
          config: {},
        },
      });
      await createTestWidget({
        data: { dashboardId: allowed.id, chartId: chart.id, pageId, layout: { x: 0, y: 0, w: 4, h: 3 } },
      });
      return chart.id;
    };
    limited.openChart = await chartOn("Open", limited.openPage);
    limited.closedChart = await chartOn("Closed", limited.closedPage);
    await replaceTeamDashboardLimits(fixture.organizationId, limited.team, [allowed.id]);
    // A granted workspace whose only dashboard the team's limit leaves out.
    limited.leftOutWorkspace = (
      await prisma.workspace.create({ data: { name: "Left out", organizationId: fixture.organizationId } })
    ).id;
    await prisma.workspaceTeam.create({
      data: { workspaceId: limited.leftOutWorkspace, teamId: limited.team, permission: "read" },
    });
    await createTestDashboard({
      data: { name: "Not limited in", workspaceId: limited.leftOutWorkspace, createdBy: fixture.users.owner },
    });
    await prisma.dashboardPageTeam.create({ data: { pageId: limited.closedPage, teamId: otherTeam.id } });

    const region = await prisma.memberAttributeKey.create({
      data: { organizationId: fixture.organizationId, key: "region", label: "Region" },
    });
    await prisma.memberAttributeValue.create({
      data: {
        attributeKeyId: region.id,
        userId: limited.viewer,
        organizationId: fixture.organizationId,
        value: "Web",
        normalizedValue: "web",
      },
    });
    await prisma.feedbackDirectoryViewerCondition.create({
      data: {
        feedbackDirectoryId: fixture.datasetId,
        field: "FeedbackRecords.sourceName",
        attributeKeyId: region.id,
      },
    });
    await synchronizeAuthzedIntegrationFixture();
  }, 120_000);

  const dashboardOf = async (response: Response) =>
    (
      (await response.json()) as {
        data: { pages: { id: string }[]; widgets: { chartId: string | null }[]; viewerAccess: unknown };
      }
    ).data;

  test("lands only in workspaces where a dashboard opens for the viewer", async () => {
    const workspaces = await listDashboardViewerWorkspaces(limited.viewer, fixture.organizationId);
    expect(workspaces.map(({ id }) => id)).toEqual([fixture.workspaceId]);
  });

  test("lists and opens only the dashboards the team's limit names", async () => {
    const listed = await listV3Dashboards({
      query: ZV3DashboardListQuery.parse({ workspaceId: fixture.workspaceId }),
      ...ctx(limited.viewer),
    });
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as { data: { id: string }[] }).data.map(({ id }) => id)).toEqual([
      limited.allowed,
    ]);
    expect((await getV3Dashboard({ dashboardId: ids.dashboard, ...ctx(limited.viewer) })).status).toBe(403);
  });

  test("a dashboard read keeps only the pages the viewer opens, and says which records they see", async () => {
    // The read probes the dataset under the viewer's claim; a record must match for access to read as set up.
    cubeFake.rows = [{ "FeedbackRecords.count": 1 }];
    const response = await getV3Dashboard({ dashboardId: limited.allowed, ...ctx(limited.viewer) });
    expect(response.status, await response.clone().text()).toBe(200);
    const dashboard = await dashboardOf(response);
    expect(dashboard.pages.map(({ id }) => id)).toEqual([limited.openPage]);
    expect(dashboard.widgets.map(({ chartId }) => chartId)).toEqual([limited.openChart]);
    expect(dashboard.viewerAccess).toEqual({
      status: "restricted",
      chips: [{ label: "Source name", values: ["Web"], attributeLabel: "Region" }],
    });
  });

  test("chart data only for a chart on a page the viewer opens", async () => {
    const data = (chartId: string) =>
      getV3DashboardChartData({
        dashboardId: limited.allowed,
        chartId,
        query: ZV3DashboardChartDataQuery.parse({}),
        ...ctx(limited.viewer, "/api/v3/dashboards/charts/data"),
      });
    expect((await data(limited.openChart)).status).toBe(200);
    // A chart on a page the viewer cannot open answers like a chart not on the dashboard (ENG-7472).
    expect((await data(limited.closedChart)).status).toBe(404);
  });

  test("owners see every page and every record", async () => {
    const dashboard = await dashboardOf(
      await getV3Dashboard({ dashboardId: limited.allowed, ...ctx(fixture.users.owner) })
    );
    expect(dashboard.pages).toHaveLength(2);
    expect(dashboard.viewerAccess).toEqual({ status: "unrestricted", chips: [] });
  });

  test("View as: an Owner reads as the viewer; the viewer may not view as anyone", async () => {
    const asViewer = await getV3Dashboard({
      dashboardId: limited.allowed,
      ...ctx(fixture.users.owner),
      viewAs: limited.viewer,
    });
    expect(asViewer.status, await asViewer.clone().text()).toBe(200);
    expect((await dashboardOf(asViewer)).pages.map(({ id }) => id)).toEqual([limited.openPage]);
    expect(
      (
        await getV3Dashboard({
          dashboardId: ids.dashboard,
          ...ctx(fixture.users.owner),
          viewAs: limited.viewer,
        })
      ).status
    ).toBe(403);
    expect(
      (
        await getV3Dashboard({
          dashboardId: limited.allowed,
          ...ctx(limited.viewer),
          viewAs: fixture.users.owner,
        })
      ).status
    ).toBe(403);
  });
});
