import {
  CHART_ID,
  DASHBOARD_ID,
  INSTANCE,
  ORGANIZATION_ID,
  REQUEST_ID,
  USER_ID,
  WORKSPACE_ID,
  contextOf,
  granted,
  refused,
  session,
} from "./__mocks__/operations-setup";
import { describe, expect, test, vi } from "vitest";
import { getDashboardReadSubject, requireDashboardsAccess } from "@/app/api/v3/lib/dashboards-access";
import { queueAuditEventBackground } from "@/modules/ee/audit-logs/lib/handler";
import { createViewerDashboardListScope } from "./dashboard-read-access";
import { listV3Dashboards } from "./operations";
import { type TDashboardListRow, listDashboardRows, listReadableDashboardRows } from "./service";

const listRow = (id: string, createdAt: string, widgetCount = 0): TDashboardListRow => ({
  id,
  workspaceId: WORKSPACE_ID,
  name: `Board ${id}`,
  createdAt: new Date(createdAt),
  updatedAt: new Date(createdAt),
  creator: null,
  _count: { widgets: widgetCount },
});

describe("listV3Dashboards", () => {
  const list = (query: Record<string, unknown> = {}) =>
    listV3Dashboards({ query: { workspaceId: WORKSPACE_ID, limit: 2, ...query }, ...contextOf() });

  test("returns the access refusal and reads nothing", async () => {
    vi.mocked(requireDashboardsAccess).mockResolvedValue(refused());

    const response = await list();

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("forbidden");
    expect(requireDashboardsAccess).toHaveBeenCalledWith(
      session,
      WORKSPACE_ID,
      "read",
      REQUEST_ID,
      INSTANCE,
      {
        allowDashboardViewer: true,
      }
    );
    expect(listDashboardRows).not.toHaveBeenCalled();
  });

  test("a Dashboard Viewer's list walks readable rows, and resumes after the scan ceiling", async () => {
    vi.mocked(requireDashboardsAccess).mockResolvedValue({ ...granted, asDashboardViewer: true } as never);
    vi.mocked(getDashboardReadSubject).mockReturnValueOnce({ type: "user", id: "viewer-1" } as never);
    const readable = vi.fn();
    vi.mocked(createViewerDashboardListScope).mockReturnValue({ readable, widgetCount: () => 0 });
    const last = listRow("clda000000000000000000099", "2026-02-01T00:00:00.000Z");
    vi.mocked(listReadableDashboardRows).mockResolvedValue({ rows: [], resumeAfter: last });

    const response = await list({ "filter[chartId][eq]": CHART_ID });

    expect(response.status).toBe(200);
    expect(listDashboardRows).not.toHaveBeenCalled();
    expect(createViewerDashboardListScope).toHaveBeenCalledWith(
      { type: "user", id: "viewer-1" },
      WORKSPACE_ID,
      CHART_ID
    );
    expect(vi.mocked(listReadableDashboardRows).mock.calls[0][0].readable).toBe(readable);
    const body = await response.json();
    expect(body.data).toEqual([]);
    expect(typeof body.meta.nextCursor).toBe("string");
  });

  test("a Dashboard Viewer's list counts only the widgets on pages they can open", async () => {
    vi.mocked(requireDashboardsAccess).mockResolvedValue({ ...granted, asDashboardViewer: true } as never);
    vi.mocked(getDashboardReadSubject).mockReturnValueOnce({ type: "user", id: "viewer-1" } as never);
    vi.mocked(createViewerDashboardListScope).mockReturnValue({ readable: vi.fn(), widgetCount: () => 2 });
    vi.mocked(listReadableDashboardRows).mockResolvedValue({
      rows: [listRow(DASHBOARD_ID, "2026-03-01T00:00:00.000Z", 5)],
      resumeAfter: null,
    });

    const body = await (await list()).json();

    expect((body.data as { widgetCount: number }[]).map((row) => row.widgetCount)).toEqual([2]);
  });

  test("audits a View as list once against the workspace, even when it lists nothing", async () => {
    vi.mocked(requireDashboardsAccess).mockResolvedValue({
      ...granted,
      viewAs: { userId: "clus000000000000000000009", actorUserId: USER_ID },
    });
    vi.mocked(listDashboardRows).mockResolvedValue([]);

    const response = await list({ viewAs: "clus000000000000000000009" });

    expect(response.status).toBe(200);
    expect(queueAuditEventBackground).toHaveBeenCalledTimes(1);
    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "viewedAs",
        targetType: "workspace",
        targetId: WORKSPACE_ID,
        userId: USER_ID,
        organizationId: ORGANIZATION_ID,
        newObject: { workspaceId: WORKSPACE_ID, viewedAsUserId: "clus000000000000000000009" },
      })
    );
  });

  test("does not audit an ordinary list read", async () => {
    vi.mocked(listDashboardRows).mockResolvedValue([]);

    expect((await list()).status).toBe(200);
    expect(queueAuditEventBackground).not.toHaveBeenCalled();
  });

  test("scopes the read to the authorized workspace and serializes a widget count", async () => {
    vi.mocked(requireDashboardsAccess).mockResolvedValue({ ...granted, workspaceId: "clws_resolved" });
    vi.mocked(listDashboardRows).mockResolvedValue([listRow(DASHBOARD_ID, "2026-03-01T00:00:00.000Z", 3)]);

    const response = await list({ "filter[name][contains]": "event", "filter[chartId][eq]": CHART_ID });

    expect(response.status).toBe(200);
    expect(listDashboardRows).toHaveBeenCalledWith({
      filter: { workspaceId: "clws_resolved", nameContains: "event", chartId: CHART_ID },
      cursor: null,
      limit: 2,
    });
    const body = await response.json();
    expect(body.meta).toEqual({ limit: 2, nextCursor: null });
    expect(body.data).toEqual([
      {
        id: DASHBOARD_ID,
        workspaceId: WORKSPACE_ID,
        name: `Board ${DASHBOARD_ID}`,
        creator: null,
        widgetCount: 3,
        createdAt: "2026-03-01T00:00:00.000Z",
        updatedAt: "2026-03-01T00:00:00.000Z",
      },
    ]);
  });

  test("trims the extra row into a cursor that resumes after the last row of the page", async () => {
    vi.mocked(listDashboardRows).mockResolvedValueOnce([
      listRow("clda00000000000000000000c", "2026-03-03T00:00:00.000Z"),
      listRow("clda00000000000000000000b", "2026-03-02T00:00:00.000Z"),
      listRow("clda00000000000000000000a", "2026-03-01T00:00:00.000Z"),
    ]);

    const first = await (await list()).json();
    expect((first.data as { id: string }[]).map((row) => row.id)).toEqual([
      "clda00000000000000000000c",
      "clda00000000000000000000b",
    ]);
    expect(first.meta.nextCursor).toEqual(expect.any(String));

    vi.mocked(listDashboardRows).mockResolvedValueOnce([]);
    const second = await list({ cursor: first.meta.nextCursor });

    expect(second.status).toBe(200);
    expect(vi.mocked(listDashboardRows).mock.calls[1][0].cursor).toMatchObject({
      value: "2026-03-02T00:00:00.000Z",
      id: "clda00000000000000000000b",
    });
  });

  test("refuses a cursor minted for another filter set with 400 naming the cursor", async () => {
    vi.mocked(listDashboardRows).mockResolvedValueOnce([
      listRow("clda00000000000000000000c", "2026-03-03T00:00:00.000Z"),
      listRow("clda00000000000000000000b", "2026-03-02T00:00:00.000Z"),
      listRow("clda00000000000000000000a", "2026-03-01T00:00:00.000Z"),
    ]);
    const { meta } = await (await list()).json();

    const response = await list({ cursor: meta.nextCursor, "filter[name][contains]": "other" });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.code).toBe("bad_request");
    expect(body.invalid_params).toEqual([
      { name: "cursor", reason: "The cursor was issued for a different filter set." },
    ]);
    expect(listDashboardRows).toHaveBeenCalledTimes(1);
  });

  test("refuses a malformed cursor with 400", async () => {
    const response = await list({ cursor: "not-a-cursor" });

    expect(response.status).toBe(400);
    expect((await response.json()).invalid_params).toEqual([
      { name: "cursor", reason: "The cursor is invalid." },
    ]);
    expect(listDashboardRows).not.toHaveBeenCalled();
  });

  test("maps an unexpected failure to a 500 that does not echo it", async () => {
    vi.mocked(listDashboardRows).mockRejectedValue(new Error("relation Dashboard does not exist"));

    const response = await list();

    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.code).toBe("internal_server_error");
    expect(JSON.stringify(body)).not.toContain("relation Dashboard");
  });
});
