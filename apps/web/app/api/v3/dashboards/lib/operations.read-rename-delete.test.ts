import {
  CHART_ID,
  DASHBOARD_ID,
  INSTANCE,
  ORGANIZATION_ID,
  PAGE_ID,
  REQUEST_ID,
  USER_ID,
  WIDGET_A,
  WORKSPACE_ID,
  auditLog,
  contextOf,
  dashboardRow,
  granted,
  prismaError,
  refused,
  session,
  uniqueViolation,
} from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { requireDashboardsAccess } from "@/app/api/v3/lib/dashboards-access";
import { problemDashboardsPlanRequired } from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { capturePostHogEvent } from "@/lib/posthog";
import { limitEmbeddedChartDashboards } from "./dashboard-read-access";
import {
  createV3Dashboard,
  deleteV3Dashboard,
  duplicateV3Dashboard,
  getV3Dashboard,
  renameV3Dashboard,
} from "./operations";
import {
  createDashboardRow,
  deleteDashboardRow,
  duplicateDashboardRow,
  getDashboardResourceRow,
  renameDashboardRow,
} from "./service";

const COPY_ID = "clda000000000000000000002";
const apiKey = { apiKeyId: "key_1", workspacePermissions: [] } as never;
const recordNotFound = () => prismaError(PrismaErrorType.RecordNotFound);

describe("getV3Dashboard", () => {
  const get = () => getV3Dashboard({ dashboardId: DASHBOARD_ID, ...contextOf() });

  test("answers 403 for a dashboard that does not exist", async () => {
    vi.mocked(getDashboardResourceRow).mockResolvedValue(null);

    const response = await get();

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("forbidden");
    expect(requireDashboardsAccess).not.toHaveBeenCalled();
  });

  test("authorizes read on the dashboard's own workspace and returns its widgets with their charts", async () => {
    vi.mocked(getDashboardResourceRow).mockResolvedValue(dashboardRow({ workspaceId: "clws_row" }));

    const response = await get();

    expect(response.status).toBe(200);
    expect(getDashboardResourceRow).toHaveBeenCalledWith(DASHBOARD_ID);
    expect(requireDashboardsAccess).toHaveBeenCalledWith(session, "clws_row", "read", REQUEST_ID, INSTANCE, {
      allowDashboardViewer: true,
    });
    const { data } = await response.json();
    expect(data).toMatchObject({
      id: DASHBOARD_ID,
      name: "Board",
      creator: { name: "Editor" },
      createdAt: "2026-02-01T00:00:00.000Z",
    });
    expect(data.pages).toEqual([{ id: PAGE_ID, name: "Overview", order: 0, limited: false, teamIds: [] }]);
    expect(data.widgets).toEqual([
      {
        id: WIDGET_A,
        pageId: PAGE_ID,
        kind: "chart",
        chartId: CHART_ID,
        layout: { x: 0, y: 0, w: 6, h: 4 },
        order: 0,
        chart: expect.objectContaining({ id: CHART_ID, dashboards: [{ id: DASHBOARD_ID, name: "Board" }] }),
        content: null,
      },
    ]);
  });

  test("embeds each chart with only the dashboards the reader can open", async () => {
    vi.mocked(getDashboardResourceRow).mockResolvedValue(dashboardRow());
    vi.mocked(limitEmbeddedChartDashboards).mockImplementationOnce((_access, widgets) =>
      Promise.resolve(
        widgets.map((widget) => ({ ...widget, chart: widget.chart && { ...widget.chart, widgets: [] } }))
      )
    );

    const { data } = await (await get()).json();

    expect(vi.mocked(limitEmbeddedChartDashboards).mock.calls[0][1]).toHaveLength(1);
    expect(data.widgets[0].chart.dashboards).toEqual([]);
  });

  test("passes a plan refusal through", async () => {
    vi.mocked(getDashboardResourceRow).mockResolvedValue(dashboardRow());
    vi.mocked(requireDashboardsAccess).mockResolvedValue(problemDashboardsPlanRequired(REQUEST_ID));

    const response = await get();

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("dashboards_plan_required");
  });

  test("maps a failed read to 500", async () => {
    vi.mocked(getDashboardResourceRow).mockRejectedValue(new Error("boom"));

    expect((await get()).status).toBe(500);
  });
});

describe("createV3Dashboard", () => {
  const create = (authentication: never = session, log?: TV3AuditLog) =>
    createV3Dashboard({
      body: { workspaceId: WORKSPACE_ID, name: "Board" },
      auditLog: log,
      ...contextOf(authentication),
    });

  test("needs write access and writes nothing without it", async () => {
    vi.mocked(requireDashboardsAccess).mockResolvedValue(refused());

    const response = await create();

    expect(response.status).toBe(403);
    expect(requireDashboardsAccess).toHaveBeenCalledWith(
      session,
      WORKSPACE_ID,
      "readWrite",
      REQUEST_ID,
      INSTANCE
    );
    expect(createDashboardRow).not.toHaveBeenCalled();
  });

  test("creates in the authorized workspace, answers 201 with Location, audits and tracks it", async () => {
    vi.mocked(requireDashboardsAccess).mockResolvedValue({ ...granted, workspaceId: "clws_resolved" });
    vi.mocked(createDashboardRow).mockResolvedValue(dashboardRow({ id: COPY_ID, widgets: [] }));
    const log = auditLog();

    const response = await create(session, log);

    expect(response.status).toBe(201);
    expect(response.headers.get("Location")).toBe(`/api/v3/dashboards/${COPY_ID}`);
    expect(createDashboardRow).toHaveBeenCalledWith({
      workspaceId: "clws_resolved",
      name: "Board",
      createdBy: USER_ID,
    });
    const { data } = await response.json();
    expect(data).toMatchObject({ id: COPY_ID, name: "Board", widgets: [] });
    expect(log).toMatchObject({
      targetId: COPY_ID,
      organizationId: ORGANIZATION_ID,
      newObject: expect.objectContaining({ id: COPY_ID, name: "Board" }),
    });
    expect(capturePostHogEvent).toHaveBeenCalledWith(
      USER_ID,
      "dashboard_created",
      { dashboard_id: COPY_ID },
      { organizationId: ORGANIZATION_ID, workspaceId: "clws_resolved" }
    );
  });

  test("an API key creates without a creator and without a product event", async () => {
    vi.mocked(createDashboardRow).mockResolvedValue(dashboardRow({ creator: null, widgets: [] }));

    const response = await create(apiKey);

    expect(response.status).toBe(201);
    expect(vi.mocked(createDashboardRow).mock.calls[0][0].createdBy).toBeNull();
    expect(capturePostHogEvent).not.toHaveBeenCalled();
  });

  test("answers 409 for a name the workspace already has, and audits nothing", async () => {
    vi.mocked(createDashboardRow).mockRejectedValue(uniqueViolation());
    const log = auditLog();

    const response = await create(session, log);

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("conflict");
    expect(log).toEqual({});
  });

  test("maps any other write failure to 500", async () => {
    vi.mocked(createDashboardRow).mockRejectedValue(recordNotFound());

    expect((await create()).status).toBe(500);
  });
});

describe("renameV3Dashboard", () => {
  const rename = (log?: TV3AuditLog) =>
    renameV3Dashboard({
      dashboardId: DASHBOARD_ID,
      body: { name: "Renamed" },
      auditLog: log,
      ...contextOf(),
    });

  beforeEach(() => {
    vi.mocked(getDashboardResourceRow).mockResolvedValue(dashboardRow());
  });

  test("answers 403 for a missing dashboard and for a caller without write access", async () => {
    vi.mocked(getDashboardResourceRow).mockResolvedValueOnce(null);
    expect((await rename()).status).toBe(403);

    vi.mocked(requireDashboardsAccess).mockResolvedValueOnce(refused());
    expect((await rename()).status).toBe(403);
    expect(requireDashboardsAccess).toHaveBeenCalledWith(
      session,
      WORKSPACE_ID,
      "readWrite",
      REQUEST_ID,
      INSTANCE,
      undefined
    );

    expect(renameDashboardRow).not.toHaveBeenCalled();
  });

  test("renames and audits the old and new name", async () => {
    vi.mocked(renameDashboardRow).mockResolvedValue(dashboardRow({ name: "Renamed" }));
    const log = auditLog();

    const response = await rename(log);

    expect(response.status).toBe(200);
    expect(renameDashboardRow).toHaveBeenCalledWith(DASHBOARD_ID, "Renamed");
    expect((await response.json()).data.name).toBe("Renamed");
    expect(log).toEqual({
      targetId: DASHBOARD_ID,
      organizationId: ORGANIZATION_ID,
      oldObject: { id: DASHBOARD_ID, name: "Board" },
      newObject: { id: DASHBOARD_ID, name: "Renamed" },
    });
  });

  test("answers 409 for a taken name", async () => {
    vi.mocked(renameDashboardRow).mockRejectedValue(uniqueViolation());

    const response = await rename();

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe(
      "A dashboard with this name already exists in this workspace."
    );
  });

  test("answers 403 when the dashboard was deleted between the read and the write", async () => {
    vi.mocked(renameDashboardRow).mockRejectedValue(recordNotFound());

    const response = await rename();

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("forbidden");
  });

  test("maps any other failure to 500", async () => {
    vi.mocked(renameDashboardRow).mockRejectedValue(new Error("boom"));

    expect((await rename()).status).toBe(500);
  });
});

describe("duplicateV3Dashboard", () => {
  const duplicate = (name?: string, log?: TV3AuditLog) =>
    duplicateV3Dashboard({
      dashboardId: DASHBOARD_ID,
      body: name === undefined ? {} : { name },
      auditLog: log,
      ...contextOf(),
    });

  beforeEach(() => {
    vi.mocked(getDashboardResourceRow).mockResolvedValue(dashboardRow());
  });

  test("needs write access on the source's workspace", async () => {
    vi.mocked(requireDashboardsAccess).mockResolvedValue(refused());

    expect((await duplicate()).status).toBe(403);
    expect(vi.mocked(requireDashboardsAccess).mock.calls[0][2]).toBe("readWrite");
    expect(duplicateDashboardRow).not.toHaveBeenCalled();
  });

  test("answers 201 with Location and audits the source it was copied from", async () => {
    vi.mocked(duplicateDashboardRow).mockResolvedValue(dashboardRow({ id: COPY_ID, name: "Board (copy)" }));
    const log = auditLog();

    const response = await duplicate(undefined, log);

    expect(response.status).toBe(201);
    expect(response.headers.get("Location")).toBe(`/api/v3/dashboards/${COPY_ID}`);
    expect(duplicateDashboardRow).toHaveBeenCalledWith({
      sourceId: DASHBOARD_ID,
      name: undefined,
      createdBy: USER_ID,
    });
    expect((await response.json()).data).toMatchObject({ id: COPY_ID, name: "Board (copy)" });
    expect(log).toMatchObject({
      targetId: COPY_ID,
      organizationId: ORGANIZATION_ID,
      newObject: expect.objectContaining({ id: COPY_ID, duplicatedFrom: DASHBOARD_ID }),
    });
  });

  test("retries a generated name a concurrent copy took first", async () => {
    vi.mocked(duplicateDashboardRow)
      .mockRejectedValueOnce(uniqueViolation())
      .mockResolvedValueOnce(dashboardRow({ id: COPY_ID, name: "Board (copy 2)" }));

    const response = await duplicate();

    expect(response.status).toBe(201);
    expect(duplicateDashboardRow).toHaveBeenCalledTimes(2);
  });

  test("gives up on a generated name with 409 after three clashes", async () => {
    vi.mocked(duplicateDashboardRow).mockRejectedValue(uniqueViolation());

    const response = await duplicate();

    expect(response.status).toBe(409);
    expect(duplicateDashboardRow).toHaveBeenCalledTimes(3);
  });

  test("answers 409 at once for a name the caller chose", async () => {
    vi.mocked(duplicateDashboardRow).mockRejectedValue(uniqueViolation());

    const response = await duplicate("Board 2");

    expect(response.status).toBe(409);
    expect(duplicateDashboardRow).toHaveBeenCalledTimes(1);
    expect(vi.mocked(duplicateDashboardRow).mock.calls[0][0].name).toBe("Board 2");
  });

  test("answers 403 when the source was deleted before the copy was written", async () => {
    vi.mocked(duplicateDashboardRow).mockResolvedValue(null);
    const log = auditLog();

    const response = await duplicate(undefined, log);

    expect(response.status).toBe(403);
    expect(log).toEqual({});
  });

  test("does not retry any other failure, and maps it to 500", async () => {
    vi.mocked(duplicateDashboardRow).mockRejectedValue(new Error("boom"));

    expect((await duplicate()).status).toBe(500);
    expect(duplicateDashboardRow).toHaveBeenCalledTimes(1);
  });
});

describe("deleteV3Dashboard", () => {
  const remove = (log?: TV3AuditLog) =>
    deleteV3Dashboard({ dashboardId: DASHBOARD_ID, auditLog: log, ...contextOf() });

  beforeEach(() => {
    vi.mocked(getDashboardResourceRow).mockResolvedValue(dashboardRow());
  });

  test("needs write access and deletes nothing without it", async () => {
    vi.mocked(requireDashboardsAccess).mockResolvedValue(refused());

    expect((await remove()).status).toBe(403);
    expect(vi.mocked(requireDashboardsAccess).mock.calls[0][2]).toBe("readWrite");
    expect(deleteDashboardRow).not.toHaveBeenCalled();
  });

  test("answers 204 and audits the dashboard as it was", async () => {
    vi.mocked(deleteDashboardRow).mockResolvedValue({ id: DASHBOARD_ID });
    const log = auditLog();

    const response = await remove(log);

    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
    expect(deleteDashboardRow).toHaveBeenCalledWith(DASHBOARD_ID);
    expect(log).toMatchObject({
      targetId: DASHBOARD_ID,
      organizationId: ORGANIZATION_ID,
      oldObject: expect.objectContaining({
        name: "Board",
        widgets: [expect.objectContaining({ id: WIDGET_A })],
      }),
    });
  });

  test("answers 403 when a concurrent delete got there first", async () => {
    vi.mocked(deleteDashboardRow).mockRejectedValue(recordNotFound());
    const log = auditLog();

    const response = await remove(log);

    expect(response.status).toBe(403);
    expect(log).toEqual({});
  });

  test("maps any other failure to 500", async () => {
    vi.mocked(deleteDashboardRow).mockRejectedValue(new Error("boom"));

    expect((await remove()).status).toBe(500);
  });
});
