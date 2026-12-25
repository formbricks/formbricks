import {
  TABLE_QUERY,
  VALID_QUERY,
  access,
  chartId,
  dataOf,
  datasetId,
  instance,
  internalWorkspaceId,
  organizationId,
  prismaError,
  problemOf,
  requestId,
  rowOf,
  session,
} from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  refuseUnlessFeedbackDatasetAccess,
  requireDashboardsAccess,
} from "@/app/api/v3/lib/dashboards-access";
import { problemForbidden } from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { capturePostHogEvent } from "@/lib/posthog";
import { isNewReleaseWorkEnabled } from "@/lib/upgrade/compatibility";
import { loadDatasetChartFields } from "./dataset-fields";
import { createV3Chart, getV3Chart, listV3Charts } from "./operations";
import { ZV3ChartResource } from "./resources";
import { createChartRow, getChartResourceRow, listChartResourceRows } from "./service";

const workspaceId = "clws000000000000000000001";
const apiKey = { apiKeyId: "key_1", workspacePermissions: [] } as unknown as TV3Authentication;

describe("listV3Charts", () => {
  const list = (query: Record<string, unknown> = {}, authentication: TV3Authentication = session) =>
    listV3Charts({
      query: { workspaceId, limit: 2, ...query },
      authentication,
      requestId,
      instance,
    });

  test("returns the gate's refusal without reading any chart", async () => {
    vi.mocked(requireDashboardsAccess).mockResolvedValue(problemForbidden(requestId, undefined, instance));

    const response = await list();

    expect(response.status).toBe(403);
    expect(requireDashboardsAccess).toHaveBeenCalledWith(session, workspaceId, "read", requestId, instance);
    expect(listChartResourceRows).not.toHaveBeenCalled();
  });

  test("reads the authorized workspace with the filters and serializes each chart", async () => {
    vi.mocked(listChartResourceRows).mockResolvedValue([rowOf()]);

    const response = await list({ "filter[name][contains]": "nps", "filter[datasetId][eq]": datasetId });

    expect(response.status).toBe(200);
    expect(listChartResourceRows).toHaveBeenCalledWith({
      filter: { workspaceId: internalWorkspaceId, nameContains: "nps", datasetId },
      cursor: null,
      limit: 2,
    });
    const body = (await response.json()) as { data: unknown[]; meta: unknown };
    expect(body.meta).toEqual({ limit: 2, nextCursor: null });
    expect(body.data).toHaveLength(1);
    expect(ZV3ChartResource.parse(body.data[0])).toEqual({
      id: chartId,
      workspaceId: internalWorkspaceId,
      datasetId,
      name: "NPS by month",
      type: "bar",
      query: VALID_QUERY,
      config: { showLegend: true },
      creator: { name: "Ada" },
      dashboards: [{ id: "cldb000000000000000000001", name: "Alpha" }],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    });
  });

  test("hands out a cursor when another page follows, and resumes after the last chart with it", async () => {
    const rows = [
      rowOf({ id: "clch000000000000000000003", createdAt: new Date("2026-03-01T00:00:00.000Z") }),
      rowOf({ id: "clch000000000000000000002", createdAt: new Date("2026-02-01T00:00:00.000Z") }),
      rowOf({ id: "clch000000000000000000001", createdAt: new Date("2026-01-01T00:00:00.000Z") }),
    ];
    vi.mocked(listChartResourceRows).mockResolvedValueOnce(rows);

    const first = (await (await list()).json()) as {
      data: { id: string }[];
      meta: { nextCursor: string | null };
    };
    expect(first.data.map((chart) => chart.id)).toEqual([
      "clch000000000000000000003",
      "clch000000000000000000002",
    ]);
    expect(first.meta.nextCursor).toEqual(expect.any(String));

    vi.mocked(listChartResourceRows).mockResolvedValueOnce([rows[2]]);
    const second = await list({ cursor: first.meta.nextCursor });

    expect(second.status).toBe(200);
    expect(vi.mocked(listChartResourceRows).mock.calls[1][0].cursor).toMatchObject({
      value: "2026-02-01T00:00:00.000Z",
      id: "clch000000000000000000002",
    });
    expect(((await second.json()) as { meta: unknown }).meta).toEqual({ limit: 2, nextCursor: null });
  });

  test("refuses a cursor minted for another filter set, or one that is not a cursor, with 400 naming it", async () => {
    vi.mocked(listChartResourceRows).mockResolvedValueOnce([
      rowOf({ id: "clch000000000000000000002" }),
      rowOf({ id: "clch000000000000000000001" }),
      rowOf({ id: "clch000000000000000000000" }),
    ]);
    const { meta } = (await (await list()).json()) as { meta: { nextCursor: string } };
    vi.mocked(listChartResourceRows).mockClear();

    for (const [query, reason] of [
      [
        { cursor: meta.nextCursor, "filter[name][contains]": "other" },
        "The cursor was issued for a different filter set.",
      ],
      [{ cursor: "not-a-cursor" }, "The cursor is invalid."],
    ] as const) {
      const response = await list(query);
      expect(response.status).toBe(400);
      const problem = await problemOf(response);
      expect(problem.code).toBe("bad_request");
      expect(problem.invalid_params).toEqual([{ name: "cursor", reason }]);
    }
    expect(listChartResourceRows).not.toHaveBeenCalled();
  });

  test("answers an unexpected failure with a 500 that does not echo it", async () => {
    vi.mocked(listChartResourceRows).mockRejectedValue(new Error("relation secret_table does not exist"));

    const response = await list();

    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("secret_table");
  });
});

describe("getV3Chart", () => {
  const get = (authentication: TV3Authentication = session) =>
    getV3Chart({ chartId, authentication, requestId, instance });

  test("authorizes the chart's own workspace for read and returns it", async () => {
    const response = await get();

    expect(response.status).toBe(200);
    expect(getChartResourceRow).toHaveBeenCalledWith(chartId);
    expect(requireDashboardsAccess).toHaveBeenCalledWith(
      session,
      internalWorkspaceId,
      "read",
      requestId,
      instance
    );
    expect(await dataOf(response)).toMatchObject({ id: chartId, datasetId, name: "NPS by month" });
  });

  test("answers a missing chart with the same 403 as a forbidden one, without checking access", async () => {
    vi.mocked(getChartResourceRow).mockResolvedValue(null);

    const response = await get();

    expect(response.status).toBe(403);
    expect((await problemOf(response)).code).toBe("forbidden");
    expect(requireDashboardsAccess).not.toHaveBeenCalled();
  });

  test("passes the access gate's refusal through", async () => {
    vi.mocked(requireDashboardsAccess).mockResolvedValue(new Response(null, { status: 401 }));

    expect((await get()).status).toBe(401);
  });

  test("maps a failed read to 500", async () => {
    vi.mocked(getChartResourceRow).mockRejectedValue(new Error("boom"));

    expect((await get()).status).toBe(500);
  });
});

describe("createV3Chart", () => {
  const body = {
    workspaceId,
    datasetId,
    name: "Weekly NPS",
    type: "bar" as const,
    query: VALID_QUERY,
  };
  const create = (
    overrides: Record<string, unknown> = {},
    authentication: TV3Authentication = session,
    auditLog?: TV3AuditLog
  ) =>
    createV3Chart({
      body: { ...body, ...overrides },
      authentication,
      requestId,
      instance,
      auditLog,
    });

  beforeEach(() => {
    vi.mocked(createChartRow).mockResolvedValue(rowOf({ name: "Weekly NPS", widgets: [] }));
  });

  test("checks a new chart's topic fields against the dataset's taxonomy (ENG-6989)", async () => {
    const query = { measures: ["FeedbackRecords.count"], dimensions: ["FeedbackRecords.topic"] };
    vi.mocked(loadDatasetChartFields).mockResolvedValueOnce({
      embeddedFields: [],
      topics: { status: "forbidden" },
    });

    const response = await create({ query });

    expect(loadDatasetChartFields).toHaveBeenCalledWith(session, access, datasetId, query, {
      checkTopics: true,
    });
    expect(response.status).toBe(422);
    expect(createChartRow).not.toHaveBeenCalled();
  });

  test("answers 502 when Hub could not load the topics a new chart names: the caller may retry", async () => {
    const query = { measures: ["FeedbackRecords.count"], dimensions: ["FeedbackRecords.topic"] };
    vi.mocked(loadDatasetChartFields).mockResolvedValueOnce({
      embeddedFields: [],
      topics: { status: "unavailable" },
    });

    const response = await create({ query });

    expect(response.status).toBe(502);
    expect(createChartRow).not.toHaveBeenCalled();
  });

  test("creates the chart in the authorized workspace, audited, with a Location", async () => {
    const auditLog = {} as TV3AuditLog;

    const response = await create({ config: { showLegend: false } }, session, auditLog);

    expect(response.status).toBe(201);
    expect(response.headers.get("Location")).toBe(`/api/v3/charts/${chartId}`);
    expect(requireDashboardsAccess).toHaveBeenCalledWith(
      session,
      workspaceId,
      "readWrite",
      requestId,
      instance
    );
    expect(refuseUnlessFeedbackDatasetAccess).toHaveBeenCalledWith(
      session,
      access,
      datasetId,
      "readWrite",
      requestId,
      instance
    );
    expect(createChartRow).toHaveBeenCalledWith({
      workspaceId: internalWorkspaceId,
      datasetId,
      name: "Weekly NPS",
      type: "bar",
      query: VALID_QUERY,
      config: { showLegend: false },
      createdBy: "user_1",
    });
    const chart = await dataOf(response);
    expect(chart).toMatchObject({ id: chartId, name: "Weekly NPS", dashboards: [] });
    expect(auditLog).toMatchObject({ targetId: chartId, organizationId, newObject: chart });
    expect(capturePostHogEvent).toHaveBeenCalledWith(
      "user_1",
      "chart_created",
      { chart_id: chartId },
      { organizationId, workspaceId: internalWorkspaceId }
    );
  });

  test("stores the query as the validator returns it, with all-time as no range", async () => {
    await create({
      query: {
        measures: ["FeedbackRecords.count"],
        timeDimensions: [
          { dimension: "FeedbackRecords.collectedAt", granularity: "week", dateRange: "all-time" },
        ],
      },
    });

    expect(vi.mocked(createChartRow).mock.calls[0][0].query).toEqual({
      measures: ["FeedbackRecords.count"],
      timeDimensions: [{ dimension: "FeedbackRecords.collectedAt", granularity: "week" }],
    });
  });

  test("records an API key's chart with no creator, empty config, and no product event", async () => {
    const response = await create({}, apiKey);

    expect(response.status).toBe(201);
    expect(createChartRow).toHaveBeenCalledWith(expect.objectContaining({ createdBy: null, config: {} }));
    expect(capturePostHogEvent).not.toHaveBeenCalled();
  });

  test("returns the workspace gate's refusal without checking the dataset", async () => {
    vi.mocked(requireDashboardsAccess).mockResolvedValue(problemForbidden(requestId, undefined, instance));

    expect((await create()).status).toBe(403);
    expect(refuseUnlessFeedbackDatasetAccess).not.toHaveBeenCalled();
    expect(createChartRow).not.toHaveBeenCalled();
  });

  test("returns the dataset refusal and creates nothing", async () => {
    vi.mocked(refuseUnlessFeedbackDatasetAccess).mockResolvedValue(
      problemForbidden(requestId, "You are not authorized to use this Feedback Dataset", instance)
    );

    const response = await create();

    expect(response.status).toBe(403);
    expect(createChartRow).not.toHaveBeenCalled();
  });

  test("refuses a query the validator rejects with 422 naming every problem", async () => {
    const response = await create({
      query: { measures: ["FeedbackRecords.tenantId"], ungrouped: true },
    });

    expect(response.status).toBe(422);
    const problem = await problemOf(response);
    expect(problem.code).toBe("unprocessable_content");
    expect(problem.invalid_params?.map((param) => param.name).sort()).toEqual(
      ["query.measures[0]", "query.ungrouped"].sort()
    );
    expect(createChartRow).not.toHaveBeenCalled();
  });

  test("refuses a matrix chart until the online upgrade has finished, and allows it after", async () => {
    vi.mocked(isNewReleaseWorkEnabled).mockResolvedValue(false);

    const refused = await create({ type: "matrix" });
    expect(refused.status).toBe(422);
    expect((await problemOf(refused)).invalid_params?.map((param) => param.name)).toEqual(["type"]);
    expect(createChartRow).not.toHaveBeenCalled();

    // Other types are not gated by the upgrade.
    expect((await create({ type: "pie" })).status).toBe(201);

    vi.mocked(isNewReleaseWorkEnabled).mockResolvedValue(true);
    expect((await create({ type: "matrix" })).status).toBe(201);
  });

  test("creates a Response table from its own query, and refuses a chart query for one (ENG-8564)", async () => {
    const created = await create({ type: "response_table", query: TABLE_QUERY });
    expect(created.status).toBe(201);
    expect(createChartRow).toHaveBeenCalledWith(
      expect.objectContaining({ type: "response_table", query: TABLE_QUERY })
    );

    const refused = await create({ type: "response_table" });
    expect(refused.status).toBe(422);
    expect((await create({ query: TABLE_QUERY })).status).toBe(422);
    expect(createChartRow).toHaveBeenCalledTimes(1);

    // Pods of the previous release cannot read the type back while the upgrade runs.
    vi.mocked(isNewReleaseWorkEnabled).mockResolvedValue(false);
    const early = await create({ type: "response_table", query: TABLE_QUERY });
    expect(early.status).toBe(422);
    expect((await problemOf(early)).detail).toBe("Response tables are not available yet");
  });

  test("answers a name already used in the workspace with 409", async () => {
    vi.mocked(createChartRow).mockRejectedValue(prismaError("P2002"));

    const response = await create();

    expect(response.status).toBe(409);
    const problem = await problemOf(response);
    expect(problem.code).toBe("conflict");
    expect(problem.detail).toBe("A chart with this name already exists in this workspace.");
    expect(capturePostHogEvent).not.toHaveBeenCalled();
  });

  test("answers any other write failure with 500", async () => {
    vi.mocked(createChartRow).mockRejectedValue(prismaError("P2003"));

    expect((await create()).status).toBe(500);
  });
});
