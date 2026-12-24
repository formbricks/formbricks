import { ctx, entitlement, fixture, ids } from "./__mocks__/dashboard-viewer-access-integration-setup";
import { NextRequest } from "next/server";
import { describe, expect, test } from "vitest";
import { getV3ChartData, previewV3Chart } from "@/app/api/v3/charts/lib/data-operations";
import { listV3ChartFieldValues } from "@/app/api/v3/charts/lib/field-operations";
import { createV3Chart, getV3Chart, listV3Charts } from "@/app/api/v3/charts/lib/operations";
import {
  ZV3ChartDataQuery,
  ZV3ChartFieldValuesQuery,
  ZV3ChartListQuery,
  ZV3ChartPreviewBody,
} from "@/app/api/v3/charts/lib/schemas";
import { listV3Contacts } from "@/app/api/v3/contacts/lib/operations";
import { getV3DashboardChartData } from "@/app/api/v3/dashboards/lib/chart-data-operations";
import { listV3DashboardFilterValues } from "@/app/api/v3/dashboards/lib/filter-values-operations";
import {
  createV3Dashboard,
  deleteV3Dashboard,
  duplicateV3Dashboard,
  getV3Dashboard,
  listV3Dashboards,
  renameV3Dashboard,
} from "@/app/api/v3/dashboards/lib/operations";
import {
  ZV3DashboardChartDataQuery,
  ZV3DashboardFilterValuesQuery,
  ZV3DashboardListQuery,
} from "@/app/api/v3/dashboards/lib/schemas";
import { getV3DashboardWidget } from "@/app/api/v3/dashboards/lib/widget-operations";
import {
  getV3FeedbackRecord,
  listV3FeedbackDatasets,
  listV3FeedbackRecords,
} from "@/app/api/v3/feedbackRecords/lib/operations";
import {
  refuseUnlessFeedbackDatasetAccess,
  requireDashboardsAccess,
} from "@/app/api/v3/lib/dashboards-access";
import { getV3Response, listV3Responses } from "@/app/api/v3/responses/lib/operations";
import { getV3Survey, listV3Surveys } from "@/app/api/v3/surveys/lib/operations";
import { sessionOf } from "@/integration/dashboards-fixture";
import { can } from "@/lib/authorization";
import { cache } from "@/lib/cache";
import { feedbackRecordsGatewayAuthorizer } from "@/modules/hub/feedback-records-gateway";
import { listDashboardViewerWorkspaces } from "./dashboard-viewer-access";

/** What 30 seconds do to the kept dashboard read decisions (`withCachedDashboardDecision`). */
async function expireReadDecisions(): Promise<void> {
  await cache.runRedisOperation(async (redis) => {
    for await (const keys of redis.scanIterator({ MATCH: "*read-decision*", COUNT: 1000 })) {
      const batch = ([] as string[]).concat(keys);
      if (batch.length > 0) await redis.del(batch);
    }
  });
}

describe("SpiceDB denies a Dashboard viewer everything but dashboard reads", () => {
  const editorReads = [
    ["workspace.read", () => ({ type: "workspace", id: fixture.workspaceId })],
    ["survey.read", () => ({ type: "survey", id: ids.survey })],
    ["survey.response_read", () => ({ type: "survey", id: ids.survey })],
    ["survey.response_export", () => ({ type: "survey", id: ids.survey })],
    ["response.read", () => ({ type: "response", id: ids.response })],
    ["response.export", () => ({ type: "response", id: ids.response })],
    [
      "feedbackDirectoryAssignment.read",
      () => ({
        type: "feedbackDirectoryAssignment",
        feedbackDirectoryId: fixture.datasetId,
        workspaceId: fixture.workspaceId,
      }),
    ],
    ["feedbackDirectory.read", () => ({ type: "feedbackDirectory", id: fixture.datasetId })],
  ] as const;

  test.each([
    ["organization.read", () => ({ type: "organization", id: fixture.organizationId })],
    ["organization.read_access", () => ({ type: "organization", id: fixture.organizationId })],
    ["workspace.write", () => ({ type: "workspace", id: fixture.workspaceId })],
    ["workspace.manage", () => ({ type: "workspace", id: fixture.workspaceId })],
    ["workspace.share", () => ({ type: "workspace", id: fixture.workspaceId })],
    ["dashboard.write", () => ({ type: "dashboard", id: ids.dashboard })],
    ...editorReads,
  ] as const)("%s is denied, even with a Manage team grant", async (action, resource) => {
    for (const userId of [ids.viewer, ids.manageViewer]) {
      // The resource factory and the action are paired by the table above.
      await expect(can({ type: "user", id: userId }, action, resource() as never)).resolves.toBe(false);
    }
  });

  // Positive control for the same resources denied to viewers.
  test.each(editorReads)("%s is allowed for a read and write member", async (action, resource) => {
    await expect(can({ type: "user", id: fixture.users.editor }, action, resource() as never)).resolves.toBe(
      true
    );
  });
});

describe("SpiceDB grants a Dashboard viewer the dashboard reads of its teams' workspaces", () => {
  const dashboardRead = (userId: string, workspaceId: string) =>
    can({ type: "user", id: userId }, "workspace.dashboard_read", { type: "workspace", id: workspaceId });

  test("workspace.dashboard_read only on a workspace one of their teams is granted, at any level", async () => {
    await expect(dashboardRead(ids.viewer, fixture.workspaceId)).resolves.toBe(true);
    await expect(dashboardRead(ids.manageViewer, fixture.workspaceId)).resolves.toBe(true);
    await expect(dashboardRead(ids.viewer, fixture.otherWorkspaceId)).resolves.toBe(false);
    await expect(dashboardRead(ids.viewer, fixture.foreignWorkspaceId)).resolves.toBe(false);
    await expect(dashboardRead(ids.ungrantedViewer, fixture.workspaceId)).resolves.toBe(false);
    await expect(dashboardRead(ids.foreignViewer, fixture.workspaceId)).resolves.toBe(false);
  });

  test("dashboard.read admits a viewer whose team has no dashboard limit, as it does a member", async () => {
    const read = (userId: string, dashboardId: string) =>
      can({ type: "user", id: userId }, "dashboard.read", { type: "dashboard", id: dashboardId });
    await expect(read(ids.viewer, ids.dashboard)).resolves.toBe(true);
    await expect(read(ids.manageViewer, ids.dashboard)).resolves.toBe(true);
    await expect(read(fixture.users.viewer, ids.dashboard)).resolves.toBe(true);
    await expect(read(ids.viewer, ids.hiddenDashboard)).resolves.toBe(false);
  });

  test("members keep their dashboard reads, and a member without a grant still has none", async () => {
    await expect(dashboardRead(fixture.users.viewer, fixture.workspaceId)).resolves.toBe(true);
    await expect(dashboardRead(fixture.users.owner, fixture.otherWorkspaceId)).resolves.toBe(true);
    await expect(dashboardRead(fixture.users.viewer, fixture.otherWorkspaceId)).resolves.toBe(false);
  });

  test("the dashboard-bound dataset read only for a dataset assigned to the granted workspace", async () => {
    const read = (datasetId: string, workspaceId = fixture.workspaceId) =>
      can({ type: "user", id: ids.viewer }, "feedbackDirectoryAssignment.dashboard_read", {
        type: "feedbackDirectoryAssignment",
        feedbackDirectoryId: datasetId,
        workspaceId,
      });

    await expect(read(fixture.datasetId)).resolves.toBe(true);
    await expect(read(fixture.unassignedDatasetId)).resolves.toBe(false);
    await expect(read(fixture.foreignDatasetId)).resolves.toBe(false);
    await expect(read(fixture.datasetId, fixture.otherWorkspaceId)).resolves.toBe(false);
  });

  test("lists the viewer's granted workspaces, and none for a viewer with no grant", async () => {
    const granted = await listDashboardViewerWorkspaces(ids.viewer, fixture.organizationId);
    expect(granted.map(({ id }) => id).sort()).toEqual(
      [fixture.workspaceId, ids.emptyDashboardWorkspace].sort()
    );
    await expect(listDashboardViewerWorkspaces(ids.ungrantedViewer, fixture.organizationId)).resolves.toEqual(
      []
    );
    await expect(
      listDashboardViewerWorkspaces(fixture.users.viewer, fixture.organizationId)
    ).resolves.toEqual([]);
  });

  test("the Feedback Dataset gate admits a viewer only when the operation opts in", async () => {
    const access = await requireDashboardsAccess(
      sessionOf(ids.viewer),
      fixture.workspaceId,
      "read",
      "req",
      "/i",
      { allowDashboardViewer: true }
    );
    if (access instanceof Response) throw new Error(`viewer refused the workspace: ${access.status}`);
    expect(access.asDashboardViewer).toBe(true);
    const refuse = (options?: { allowDashboardViewer: boolean }) =>
      refuseUnlessFeedbackDatasetAccess(
        sessionOf(ids.viewer),
        access,
        fixture.datasetId,
        "read",
        "req",
        "/i",
        options
      );

    await expect(refuse({ allowDashboardViewer: true })).resolves.toBeNull();
    expect((await refuse())?.status).toBe(403);
  });
});

describe("dashboard-bound reads: allowed on a granted workspace, refused elsewhere", () => {
  const list = (userId: string, workspaceId: string) =>
    listV3Dashboards({
      query: ZV3DashboardListQuery.parse({ workspaceId }),
      ...ctx(userId, "/api/v3/dashboards"),
    });

  test("lists and reads the granted workspace's dashboards", async () => {
    const listed = await list(ids.viewer, fixture.workspaceId);
    expect(listed.status).toBe(200);
    const { data } = (await listed.json()) as { data: Array<{ id: string }> };
    expect(data.map(({ id }) => id)).toEqual([ids.dashboard]);

    expect((await getV3Dashboard({ dashboardId: ids.dashboard, ...ctx(ids.viewer) })).status).toBe(200);
    expect(
      (await getV3DashboardWidget({ dashboardId: ids.dashboard, widgetId: ids.widget, ...ctx(ids.viewer) }))
        .status
    ).toBe(200);
  });

  test("a Manage team grant reads, and widens nothing", async () => {
    expect((await getV3Dashboard({ dashboardId: ids.dashboard, ...ctx(ids.manageViewer) })).status).toBe(200);
    expect(
      (
        await renameV3Dashboard({
          dashboardId: ids.dashboard,
          body: { name: "Renamed" },
          ...ctx(ids.manageViewer),
        })
      ).status
    ).toBe(403);
  });

  test("a granted workspace with no dashboards lists none", async () => {
    const listed = await list(ids.viewer, ids.emptyDashboardWorkspace);
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as { data: unknown[] }).data).toEqual([]);
  });

  test("refuses a workspace the viewer's teams are not granted, and another organization's", async () => {
    expect((await list(ids.viewer, fixture.otherWorkspaceId)).status).toBe(403);
    expect((await list(ids.viewer, fixture.foreignWorkspaceId)).status).toBe(403);
    expect((await getV3Dashboard({ dashboardId: ids.hiddenDashboard, ...ctx(ids.viewer) })).status).toBe(403);
    expect((await list(ids.foreignViewer, fixture.workspaceId)).status).toBe(403);
  });

  test("a viewer with no granted workspace sees nothing", async () => {
    expect((await list(ids.ungrantedViewer, fixture.workspaceId)).status).toBe(403);
  });

  const chartData = (userId: string) =>
    getV3DashboardChartData({
      dashboardId: ids.dashboard,
      chartId: ids.chart,
      query: ZV3DashboardChartDataQuery.parse({}),
      ...ctx(userId, "/api/v3/dashboards/charts/data"),
    });
  const filterValues = (userId: string) =>
    listV3DashboardFilterValues({
      dashboardId: ids.dashboard,
      filterId: "f1",
      query: ZV3DashboardFilterValuesQuery.parse({ "filter[f1]": "equals:FeedbackRecords.sourceName" }),
      ...ctx(userId, "/api/v3/dashboards/filters/values"),
    });

  test("reads a widget's chart data and a dashboard filter's values through the dashboard", async () => {
    for (const userId of [ids.viewer, ids.manageViewer]) {
      const data = await chartData(userId);
      expect(data.status, await data.clone().text()).toBe(200);
      expect(((await data.json()) as { data: { rows: unknown[] } }).data.rows).toEqual(expect.any(Array));

      const values = await filterValues(userId);
      expect(values.status, await values.clone().text()).toBe(200);
    }
  });

  test("refuses the dashboard-bound data to a viewer without the grant, or on a lapsed plan", async () => {
    expect((await chartData(ids.ungrantedViewer)).status).toBe(403);
    expect((await filterValues(ids.foreignViewer)).status).toBe(403);

    // An allowed read decision is kept for 30 seconds, so a lapsed plan stops the viewer once it expires.
    expect((await chartData(ids.viewer)).status).toBe(200);
    entitlement.viewerRole = false;
    expect((await chartData(ids.viewer)).status).toBe(200);
    await expireReadDecisions();
    expect((await chartData(ids.viewer)).status).toBe(403);
    expect((await filterValues(ids.viewer)).status).toBe(403);
  });

  test("the operation-level gate keeps the viewer out of writes even when asked to admit them", async () => {
    const access = await requireDashboardsAccess(
      sessionOf(ids.viewer),
      fixture.workspaceId,
      "readWrite",
      "req",
      "/i",
      { allowDashboardViewer: true }
    );
    expect((access as Response).status).toBe(403);
  });
});

describe("a feedback records gateway token minted for a viewer", () => {
  // The token routes mint for any signed-in user; what a token may do is decided per request by the
  // gateway, which asks SpiceDB for `feedback_directory#read` (or org manage for a mutation). Hub itself
  // never sees the token: it accepts only the gateway's own API key.
  const listRecords = (userId: string) => {
    const url = new URL(`http://localhost/api/v3/feedbackRecords?tenant_id=${fixture.datasetId}`);
    return feedbackRecordsGatewayAuthorizer.authorize({
      request: new NextRequest(url),
      originalRequest: { method: "GET", url },
      principal: { type: "user", userId, source: "jwt" },
      requestId: "req",
    });
  };

  test("reads no records, while a member holding the same grant does", async () => {
    for (const userId of [ids.viewer, ids.manageViewer]) {
      const decision = await listRecords(userId);
      expect(decision.status).toBe("deny");
      expect(decision.status === "deny" && decision.response.status).toBe(403);
    }
    expect((await listRecords(fixture.users.viewer)).status).toBe("allow");
  });
});

describe("everything else refuses a viewer", () => {
  test.each([
    [
      "POST /dashboards",
      () =>
        createV3Dashboard({
          body: { workspaceId: fixture.workspaceId, name: "New" },
          ...ctx(ids.viewer),
        }),
    ],
    [
      "PATCH /dashboards/{id}",
      () => renameV3Dashboard({ dashboardId: ids.dashboard, body: { name: "X" }, ...ctx(ids.viewer) }),
    ],
    [
      "POST /dashboards/{id}/duplicate",
      () => duplicateV3Dashboard({ dashboardId: ids.dashboard, body: {}, ...ctx(ids.viewer) }),
    ],
    ["DELETE /dashboards/{id}", () => deleteV3Dashboard({ dashboardId: ids.dashboard, ...ctx(ids.viewer) })],
    [
      "GET /charts",
      () =>
        listV3Charts({
          query: ZV3ChartListQuery.parse({ workspaceId: fixture.workspaceId }),
          ...ctx(ids.viewer),
        }),
    ],
    ["GET /charts/{id}", () => getV3Chart({ chartId: ids.chart, ...ctx(ids.viewer) })],
    [
      "POST /charts",
      () =>
        createV3Chart({
          body: {
            workspaceId: fixture.workspaceId,
            datasetId: fixture.datasetId,
            name: "C",
            type: "bar",
            query: { measures: ["FeedbackRecords.count"] },
          },
          ...ctx(ids.viewer),
        } as never),
    ],
    [
      "POST /charts/preview",
      () =>
        previewV3Chart({
          body: ZV3ChartPreviewBody.parse({
            workspaceId: fixture.workspaceId,
            datasetId: fixture.datasetId,
            type: "bar",
            query: { measures: ["FeedbackRecords.count"] },
          }),
          ...ctx(ids.viewer),
        }),
    ],
    [
      "GET /charts/{id}/data",
      () => getV3ChartData({ chartId: ids.chart, query: ZV3ChartDataQuery.parse({}), ...ctx(ids.viewer) }),
    ],
    [
      "GET /charts/fields/{field}/values",
      () =>
        listV3ChartFieldValues({
          field: "sourceName",
          query: ZV3ChartFieldValuesQuery.parse({
            workspaceId: fixture.workspaceId,
            datasetId: fixture.datasetId,
          }),
          ...ctx(ids.viewer),
        }),
    ],
    [
      "GET /surveys",
      () =>
        listV3Surveys({
          searchParams: new URLSearchParams({ workspaceId: fixture.workspaceId }),
          ...ctx(ids.viewer),
        }),
    ],
    ["GET /surveys/{id}", () => getV3Survey({ surveyId: ids.survey, ...ctx(ids.viewer) })],
    [
      "GET /responses",
      () =>
        listV3Responses({
          searchParams: new URLSearchParams({ workspaceId: fixture.workspaceId }),
          ...ctx(ids.viewer),
        }),
    ],
    ["GET /responses/{id}", () => getV3Response({ responseId: ids.response, ...ctx(ids.viewer) })],
    [
      "GET /contact-directories/{id}/contacts",
      () =>
        listV3Contacts({
          contactDirectoryId: ids.contactDirectory,
          searchParams: new URLSearchParams(),
          ...ctx(ids.viewer),
        }),
    ],
    [
      "GET /feedback datasets",
      () => listV3FeedbackDatasets({ workspaceId: fixture.workspaceId, ...ctx(ids.viewer) }),
    ],
    [
      "GET /feedbackRecords",
      () =>
        listV3FeedbackRecords({
          workspaceId: fixture.workspaceId,
          datasetId: fixture.datasetId,
          ...ctx(ids.viewer),
        }),
    ],
    [
      "GET /feedbackRecords/{id}",
      () =>
        getV3FeedbackRecord({
          workspaceId: fixture.workspaceId,
          datasetId: fixture.datasetId,
          feedbackRecordId: "00000000-0000-4000-8000-000000000000",
          ...ctx(ids.viewer),
        }),
    ],
  ] as const)("%s answers 403", async (_operation, call) => {
    expect((await call()).status).toBe(403);
  });
});
