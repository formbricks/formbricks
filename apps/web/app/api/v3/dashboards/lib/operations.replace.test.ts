import {
  DASHBOARD_ID,
  INSTANCE,
  ORGANIZATION_ID,
  PAGE_ID,
  REQUEST_ID,
  WIDGET_A,
  WORKSPACE_ID,
  auditLog,
  contextOf,
  dashboardRow,
  refused,
  session,
  uniqueViolation,
} from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  refuseUnlessFeedbackDatasetAccess,
  requireDashboardsAccess,
} from "@/app/api/v3/lib/dashboards-access";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { findUnknownEmbeddedFilterFields } from "./embedded-filter-fields";
import { replaceV3Dashboard, setV3DashboardFilters, updateV3DashboardLayout } from "./operations";
import { canManageDashboardAccess } from "./page-access";
import { type TDashboardReplaceResult, replaceDashboardRow } from "./replace-service";
import type { TV3DashboardReplaceBody } from "./schemas";
import { getDashboardWorkspaceRow } from "./service";

const WIDGET_B = "clwi000000000000000000002";

const filterOf = (overrides: Record<string, unknown> = {}) => ({
  id: "clfi000000000000000000001",
  field: "FeedbackRecords.sourceName",
  operator: "equals",
  label: "Source",
  values: ["Web"],
  ...overrides,
});

describe("replaceV3Dashboard (PUT)", () => {
  const EXPECTED_UPDATED_AT = "2026-02-02T00:00:00.000Z";
  const widgets = [
    { widgetId: WIDGET_A, layout: { x: 0, y: 0, w: 6, h: 4 }, order: 0 },
    { widgetId: WIDGET_B, layout: { x: 6, y: 0, w: 6, h: 4 }, order: 1 },
  ];
  const replace = (log?: TV3AuditLog) =>
    replaceV3Dashboard({
      dashboardId: DASHBOARD_ID,
      body: { name: "Saved", expectedUpdatedAt: EXPECTED_UPDATED_AT, widgets },
      auditLog: log,
      ...contextOf(),
    });
  const resultIs = (result: TDashboardReplaceResult) =>
    vi.mocked(replaceDashboardRow).mockResolvedValue(result);

  beforeEach(() => {
    vi.mocked(getDashboardWorkspaceRow).mockResolvedValue({ id: DASHBOARD_ID, workspaceId: WORKSPACE_ID });
  });

  test("answers 403 for a missing dashboard and for a caller without write access, writing nothing", async () => {
    vi.mocked(getDashboardWorkspaceRow).mockResolvedValueOnce(null);
    expect((await replace()).status).toBe(403);

    vi.mocked(requireDashboardsAccess).mockResolvedValueOnce(refused());
    expect((await replace()).status).toBe(403);
    expect(vi.mocked(requireDashboardsAccess).mock.calls[0][1]).toBe(WORKSPACE_ID);
    expect(vi.mocked(requireDashboardsAccess).mock.calls[0][2]).toBe("readWrite");

    expect(replaceDashboardRow).not.toHaveBeenCalled();
  });

  test("writes the name and every widget against the caller's updatedAt, and audits before and after", async () => {
    const previous = {
      name: "Board",
      pages: [{ id: PAGE_ID, name: "Overview", order: 0, limited: false, teamIds: [] }],
      widgets: [{ id: WIDGET_A, pageId: PAGE_ID, layout: { x: 0, y: 0, w: 4, h: 4 }, order: 0 }],
    };
    resultIs({ kind: "ok", row: dashboardRow({ name: "Saved" }), previous });
    const log = auditLog();

    const response = await replace(log);

    expect(response.status).toBe(200);
    expect(replaceDashboardRow).toHaveBeenCalledWith({
      dashboardId: DASHBOARD_ID,
      workspaceId: WORKSPACE_ID,
      expectedUpdatedAt: new Date(EXPECTED_UPDATED_AT),
      name: "Saved",
      widgets,
      canManageAccess: false,
    });
    expect((await response.json()).data).toMatchObject({ id: DASHBOARD_ID, name: "Saved" });
    expect(log).toEqual({
      targetId: DASHBOARD_ID,
      organizationId: ORGANIZATION_ID,
      oldObject: previous,
      newObject: {
        name: "Saved",
        filters: [],
        openFilters: [],
        pages: [{ id: PAGE_ID, name: "Overview", order: 0, limited: false, teamIds: [] }],
        widgets: [{ id: WIDGET_A, pageId: PAGE_ID, layout: { x: 0, y: 0, w: 6, h: 4 }, order: 0 }],
      },
    });
  });

  test("asks whether the caller may manage access only when the save carries team limits", async () => {
    resultIs({ kind: "ok", row: dashboardRow(), previous: { name: "Board", pages: [], widgets: [] } });
    const body = {
      name: "Saved",
      expectedUpdatedAt: EXPECTED_UPDATED_AT,
      pages: [{ pageId: PAGE_ID, name: "Overview", order: 0, teamIds: ["clte000000000000000000001"] }],
      widgets,
    };
    vi.mocked(canManageDashboardAccess).mockResolvedValueOnce(true);
    expect((await replaceV3Dashboard({ dashboardId: DASHBOARD_ID, body, ...contextOf() })).status).toBe(200);
    expect(canManageDashboardAccess).toHaveBeenCalledWith(session, DASHBOARD_ID, ORGANIZATION_ID);
    expect(replaceDashboardRow).toHaveBeenCalledWith(
      expect.objectContaining({ pages: body.pages, canManageAccess: true })
    );
  });

  test("answers 403 for a team limit change the caller may not make, and 422 for a team it cannot pick", async () => {
    resultIs({ kind: "accessDenied" });
    expect((await replace()).status).toBe(403);
    resultIs({ kind: "ineligibleTeams", teamIds: ["clte000000000000000000001"] });
    const response = await replace();
    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params[0].name).toBe("pages");
  });

  test("answers 409 with both timestamps when the dashboard changed since the caller's read", async () => {
    resultIs({ kind: "stale", currentUpdatedAt: new Date("2026-02-03T10:00:00.000Z") });
    const log = auditLog();

    const response = await replace(log);

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe("conflict");
    expect(body.details).toEqual({
      expectedUpdatedAt: EXPECTED_UPDATED_AT,
      currentUpdatedAt: "2026-02-03T10:00:00.000Z",
    });
    expect(log).toEqual({});
  });

  test("answers 403 when the dashboard was deleted under the write", async () => {
    resultIs({ kind: "gone" });

    const response = await replace();

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("forbidden");
  });

  test("answers 500 for a refusal kind it has no answer for", async () => {
    resultIs({ kind: "bogus" } as unknown as TDashboardReplaceResult);

    expect((await replace()).status).toBe(500);
  });

  test.each([
    {
      result: {
        kind: "unknownWidgets",
        widgetIds: [WIDGET_B, "clwi_other"],
      } satisfies TDashboardReplaceResult as TDashboardReplaceResult,
      detail: "The widgets do not match the dashboard",
      reason: `Not on this dashboard: ${WIDGET_B}, clwi_other.`,
    },
    {
      result: {
        kind: "missingWidgets",
        widgetIds: [WIDGET_B],
      } satisfies TDashboardReplaceResult as TDashboardReplaceResult,
      detail: "The widgets do not match the dashboard",
      reason: expect.stringContaining(`missing: ${WIDGET_B}.`),
    },
    {
      result: {
        kind: "overlap",
        widgetIds: [WIDGET_A, WIDGET_B],
      } satisfies TDashboardReplaceResult as TDashboardReplaceResult,
      detail: "Two widgets overlap",
      reason: `Widgets ${WIDGET_A} and ${WIDGET_B} overlap. Widgets may leave gaps but not overlap.`,
    },
  ])("answers 422 on widgets for $result.kind", async ({ result, detail, reason }) => {
    resultIs(result);

    const response = await replace();

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body).toMatchObject({ code: "unprocessable_content", detail });
    expect(body.invalid_params).toEqual([{ name: "widgets", reason }]);
  });

  test.each([
    {
      case: "an operator the field refuses",
      filters: [filterOf({ operator: "gt" })],
      invalid: [{ name: "filters.0.operator", reason: "This field does not allow this operator." }],
    },
    {
      case: "a field outside the catalog",
      filters: [filterOf({ field: "FeedbackRecords.notAField" })],
      invalid: [
        {
          name: "filters.0.field",
          reason: "Must be a dimension from the field catalog or an embedded-data field.",
        },
      ],
    },
    {
      case: "a repeated filter id",
      filters: [filterOf(), filterOf({ label: "Again" })],
      invalid: [{ name: "filters.1.id", reason: "Each filter id may appear once." }],
    },
    {
      case: "values a number field cannot compare",
      filters: [filterOf({ field: "FeedbackRecords.valueNumber", operator: "gt", values: ["many"] })],
      invalid: [{ name: "filters.0.values", reason: expect.any(String) }],
    },
    {
      case: "values past the picks budget",
      filters: [filterOf({ operator: "equals", values: Array.from({ length: 5 }, () => "x".repeat(1000)) })],
      invalid: [{ name: "filters", reason: expect.any(String), code: "limit_exceeded" }],
    },
  ])(
    "answers 422 naming the filter for $case, before reading or writing anything (ENG-7061)",
    async ({ filters, invalid }) => {
      const response = await replaceV3Dashboard({
        dashboardId: DASHBOARD_ID,
        body: {
          name: "Saved",
          expectedUpdatedAt: EXPECTED_UPDATED_AT,
          widgets,
          filters: filters as TV3DashboardReplaceBody["filters"],
        },
        ...contextOf(),
      });

      expect(response.status).toBe(422);
      const body = await response.json();
      expect(body).toMatchObject({
        code: "unprocessable_content",
        detail: "The dashboard filters are not valid",
      });
      expect(body.invalid_params).toEqual(invalid);
      expect(getDashboardWorkspaceRow).not.toHaveBeenCalled();
      expect(replaceDashboardRow).not.toHaveBeenCalled();
    }
  );

  test("answers 409 for a name another dashboard has", async () => {
    vi.mocked(replaceDashboardRow).mockRejectedValue(uniqueViolation());

    const response = await replace();

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe(
      "A dashboard with this name already exists in this workspace."
    );
  });

  test("maps any other failure to 500", async () => {
    vi.mocked(replaceDashboardRow).mockRejectedValue(new Error("boom"));

    expect((await replace()).status).toBe(500);
  });
});

describe("updateV3DashboardLayout (MCP update_dashboard_layout)", () => {
  const EXPECTED_UPDATED_AT = "2026-02-02T00:00:00.000Z";
  const widgets = [{ widgetId: WIDGET_A, layout: { x: 0, y: 0, w: 12, h: 4 } }];
  const rearrange = (log?: TV3AuditLog) =>
    updateV3DashboardLayout({
      dashboardId: DASHBOARD_ID,
      body: { expectedUpdatedAt: EXPECTED_UPDATED_AT, widgets },
      auditLog: log,
      ...contextOf(),
    });

  beforeEach(() => {
    vi.mocked(getDashboardWorkspaceRow).mockResolvedValue({ id: DASHBOARD_ID, workspaceId: WORKSPACE_ID });
  });

  test("keeps the name and requires every current widget", async () => {
    vi.mocked(replaceDashboardRow).mockResolvedValue({
      kind: "ok",
      row: dashboardRow(),
      previous: { name: "Board", pages: [], widgets: [] },
    });
    const log = auditLog();

    const response = await rearrange(log);

    expect(response.status).toBe(200);
    expect(replaceDashboardRow).toHaveBeenCalledWith({
      dashboardId: DASHBOARD_ID,
      workspaceId: WORKSPACE_ID,
      expectedUpdatedAt: new Date(EXPECTED_UPDATED_AT),
      widgets,
      requireEveryWidget: true,
    });
    expect(vi.mocked(replaceDashboardRow).mock.calls[0][0]).not.toHaveProperty("name");
    expect(log).toMatchObject({ targetId: DASHBOARD_ID, organizationId: ORGANIZATION_ID });
  });

  test("refuses to drop a widget it was not told about with 422", async () => {
    vi.mocked(replaceDashboardRow).mockResolvedValue({ kind: "missingWidgets", widgetIds: [WIDGET_B] });

    const response = await rearrange();

    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params[0]).toMatchObject({ name: "widgets" });
  });

  test("returns the access refusal without writing", async () => {
    vi.mocked(requireDashboardsAccess).mockResolvedValue(refused());

    expect((await rearrange()).status).toBe(403);
    expect(replaceDashboardRow).not.toHaveBeenCalled();
  });

  test("maps an unexpected failure to 500", async () => {
    vi.mocked(getDashboardWorkspaceRow).mockRejectedValue(new Error("boom"));

    expect((await rearrange()).status).toBe(500);
  });
});

describe("setV3DashboardFilters (MCP set_dashboard_filters)", () => {
  const EXPECTED_UPDATED_AT = "2026-02-02T00:00:00.000Z";
  const filters = [
    {
      id: "clfi000000000000000000001",
      field: "FeedbackRecords.sourceName",
      operator: "equals" as const,
      label: "Source",
      values: ["Web"],
    },
  ];
  const setFilters = (log?: TV3AuditLog, sent = filters) =>
    setV3DashboardFilters({
      dashboardId: DASHBOARD_ID,
      body: { expectedUpdatedAt: EXPECTED_UPDATED_AT, filters: sent },
      auditLog: log,
      ...contextOf(),
    });

  beforeEach(() => {
    vi.mocked(getDashboardWorkspaceRow).mockResolvedValue({ id: DASHBOARD_ID, workspaceId: WORKSPACE_ID });
  });

  test("replaces only the filters, keeping the name and every widget", async () => {
    vi.mocked(replaceDashboardRow).mockResolvedValue({
      kind: "ok",
      row: dashboardRow(),
      previous: { name: "Board", filters: [], pages: [], widgets: [] },
    });
    const log = auditLog();

    const response = await setFilters(log);

    expect(response.status).toBe(200);
    expect(replaceDashboardRow).toHaveBeenCalledWith({
      dashboardId: DASHBOARD_ID,
      workspaceId: WORKSPACE_ID,
      expectedUpdatedAt: new Date(EXPECTED_UPDATED_AT),
      filters,
    });
    expect(log).toMatchObject({ targetId: DASHBOARD_ID, organizationId: ORGANIZATION_ID });
  });

  test("sends Open filters on their own, leaving the locked ones out of the write (ENG-8563)", async () => {
    vi.mocked(replaceDashboardRow).mockResolvedValue({
      kind: "ok",
      row: dashboardRow(),
      previous: { name: "Board", filters, pages: [], widgets: [] },
    });
    const openFilters = [{ ...filters[0], values: [] }];

    const response = await setV3DashboardFilters({
      dashboardId: DASHBOARD_ID,
      body: { expectedUpdatedAt: EXPECTED_UPDATED_AT, openFilters },
      ...contextOf(),
    });

    expect(response.status).toBe(200);
    expect(vi.mocked(replaceDashboardRow).mock.calls[0][0]).toMatchObject({
      openFilters,
      filters: undefined,
    });
  });

  test("names an Open filter's problem in openFilters", async () => {
    const response = await setV3DashboardFilters({
      dashboardId: DASHBOARD_ID,
      body: { expectedUpdatedAt: EXPECTED_UPDATED_AT, openFilters: [{ ...filters[0], operator: "gt" }] },
      ...contextOf(),
    });
    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params).toEqual([
      { name: "openFilters.0.operator", reason: "This field does not allow this operator." },
    ]);
  });

  test("removes every locked filter with an empty list", async () => {
    vi.mocked(replaceDashboardRow).mockResolvedValue({
      kind: "ok",
      row: dashboardRow(),
      previous: { name: "Board", filters, pages: [], widgets: [] },
    });

    expect((await setFilters(undefined, [])).status).toBe(200);
    expect(vi.mocked(replaceDashboardRow).mock.calls[0][0]).toMatchObject({ filters: [] });
  });

  test("answers 409 with the current version when the dashboard changed since the read", async () => {
    const current = new Date("2026-02-03T00:00:00.000Z");
    vi.mocked(replaceDashboardRow).mockResolvedValue({ kind: "stale", currentUpdatedAt: current });

    const response = await setFilters();

    expect(response.status).toBe(409);
    expect((await response.json()).details).toEqual({
      expectedUpdatedAt: EXPECTED_UPDATED_AT,
      currentUpdatedAt: current.toISOString(),
    });
  });

  test("asks for embedded keys only of datasets the caller may read, by the dataset read check", async () => {
    vi.mocked(replaceDashboardRow).mockResolvedValue({
      kind: "ok",
      row: dashboardRow(),
      previous: { name: "Board", filters: [], pages: [], widgets: [] },
    });
    vi.mocked(refuseUnlessFeedbackDatasetAccess).mockImplementation((_auth, _access, datasetId) =>
      Promise.resolve(datasetId === "clds000000000000000000002" ? refused() : null)
    );

    expect((await setFilters()).status).toBe(200);

    const { canReadDataset, access } = vi.mocked(findUnknownEmbeddedFilterFields).mock.calls[0][0];
    expect(access).toMatchObject({ workspaceId: WORKSPACE_ID });
    expect(await canReadDataset("clds000000000000000000001")).toBe(true);
    expect(await canReadDataset("clds000000000000000000002")).toBe(false);
    expect(refuseUnlessFeedbackDatasetAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ workspaceId: WORKSPACE_ID }),
      "clds000000000000000000002",
      "read",
      REQUEST_ID,
      INSTANCE
    );
  });

  test("answers 422 naming the filter for a catalog problem, writing nothing (ENG-7061)", async () => {
    const response = await setFilters(undefined, [{ ...filters[0], operator: "gt" as never }]);

    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params).toEqual([
      { name: "filters.0.operator", reason: "This field does not allow this operator." },
    ]);
    expect(replaceDashboardRow).not.toHaveBeenCalled();
  });

  test("returns the access refusal without writing, and maps an unexpected failure to 500", async () => {
    vi.mocked(requireDashboardsAccess).mockResolvedValueOnce(refused());
    expect((await setFilters()).status).toBe(403);
    expect(replaceDashboardRow).not.toHaveBeenCalled();

    vi.mocked(getDashboardWorkspaceRow).mockRejectedValue(new Error("boom"));
    expect((await setFilters()).status).toBe(500);
  });
});
