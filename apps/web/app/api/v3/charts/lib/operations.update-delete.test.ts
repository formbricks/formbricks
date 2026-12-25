import {
  TABLE_QUERY,
  VALID_QUERY,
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
import type { TChartQuery } from "@formbricks/types/analysis";
import {
  refuseUnlessFeedbackDatasetAccess,
  requireDashboardsAccess,
} from "@/app/api/v3/lib/dashboards-access";
import { problemForbidden } from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { isNewReleaseWorkEnabled } from "@/lib/upgrade/compatibility";
import { loadDatasetChartFields } from "./dataset-fields";
import { deleteV3Chart, updateV3Chart } from "./operations";
import { deleteChartRow, getChartResourceRow, isFeedbackDatasetGrantable, updateChartRow } from "./service";

describe("updateV3Chart", () => {
  const update = (body: Record<string, unknown>, auditLog?: TV3AuditLog) =>
    updateV3Chart({ chartId, body: body, authentication: session, requestId, instance, auditLog });

  beforeEach(() => {
    vi.mocked(updateChartRow).mockResolvedValue(rowOf({ name: "Renamed" }));
  });

  test("needs write access to the chart's Feedback Dataset to change what it reads, and writes nothing without it", async () => {
    vi.mocked(refuseUnlessFeedbackDatasetAccess).mockResolvedValue(
      problemForbidden(requestId, "You are not authorized to use this Feedback Dataset", instance)
    );

    for (const body of [{ query: { measures: ["FeedbackRecords.count"] } }, { type: "pie" }]) {
      expect((await update(body)).status).toBe(403);
    }
    expect(refuseUnlessFeedbackDatasetAccess).toHaveBeenCalledWith(
      session,
      expect.objectContaining({ workspaceId: internalWorkspaceId }),
      datasetId,
      "readWrite",
      requestId,
      instance
    );
    expect(updateChartRow).not.toHaveBeenCalled();
  });

  test("checks a changed query's topic fields against the dataset's taxonomy (ENG-6989)", async () => {
    const query = {
      measures: ["FeedbackRecords.npsScore"],
      filters: [{ member: "FeedbackRecords.responseTopic", operator: "equals", values: ["Gone"] }],
    };
    vi.mocked(loadDatasetChartFields).mockResolvedValueOnce({
      embeddedFields: [],
      topics: { status: "active", labels: { topics: ["Billing"], subtopics: [] } },
    });

    const response = await update({ query });

    expect(loadDatasetChartFields).toHaveBeenCalledWith(
      session,
      expect.objectContaining({ workspaceId: internalWorkspaceId }),
      datasetId,
      query,
      { checkTopics: true }
    );
    expect(response.status).toBe(422);
    expect(updateChartRow).not.toHaveBeenCalled();
  });

  test("answers 502 when Hub could not load the topics a changed query names", async () => {
    const query = { measures: ["FeedbackRecords.count"], dimensions: ["FeedbackRecords.responseTopic"] };
    vi.mocked(loadDatasetChartFields).mockResolvedValueOnce({
      embeddedFields: [],
      topics: { status: "unavailable" },
    });

    expect((await update({ query })).status).toBe(502);
    expect(updateChartRow).not.toHaveBeenCalled();
  });

  test("needs the dataset for a rename too while it is assigned, like every chart write", async () => {
    vi.mocked(isFeedbackDatasetGrantable).mockResolvedValue(true);
    vi.mocked(refuseUnlessFeedbackDatasetAccess).mockResolvedValue(
      problemForbidden(requestId, "You are not authorized to use this Feedback Dataset", instance)
    );

    expect((await update({ name: "Renamed" })).status).toBe(403);
    expect(updateChartRow).not.toHaveBeenCalled();
  });

  test("renames or restyles a chart whose dataset was unassigned with workspace write alone", async () => {
    vi.mocked(isFeedbackDatasetGrantable).mockResolvedValue(false);
    vi.mocked(refuseUnlessFeedbackDatasetAccess).mockResolvedValue(
      problemForbidden(requestId, "You are not authorized to use this Feedback Dataset", instance)
    );

    expect((await update({ name: "Renamed", config: { showLegend: false } })).status).toBe(200);
    expect(refuseUnlessFeedbackDatasetAccess).not.toHaveBeenCalled();
    // Changing what it reads still needs the dataset, which nobody can hold there any more.
    expect((await update({ query: { measures: ["FeedbackRecords.count"] } })).status).toBe(403);
  });

  test("keeps a relative range the stored query already had, however the editor normalized it, and only that", async () => {
    const legacy: TChartQuery = {
      measures: ["FeedbackRecords.count"],
      dimensions: ["FeedbackRecords.sourceType"],
      timeDimensions: [
        { dimension: "FeedbackRecords.collectedAt", granularity: "month", dateRange: "last 3 months" },
      ],
    };
    vi.mocked(getChartResourceRow).mockResolvedValue(rowOf({ type: "big_number", query: legacy }));

    // The editor sends back the query the data route ran: a big number's has no grouping left.
    const asRun = {
      measures: ["FeedbackRecords.count"],
      timeDimensions: [{ dimension: "FeedbackRecords.collectedAt", dateRange: "last 3 months" }],
    };
    expect((await update({ name: "Renamed", query: asRun })).status).toBe(200);

    const otherRange = {
      ...asRun,
      timeDimensions: [{ dimension: "FeedbackRecords.collectedAt", dateRange: "last 4 months" }],
    };
    expect((await update({ query: otherRange })).status).toBe(422);
  });

  test("writes only the fields sent, needs readWrite, and audits before and after", async () => {
    const auditLog = {} as TV3AuditLog;

    const response = await update({ name: "Renamed", config: { showLegend: false } }, auditLog);

    expect(response.status).toBe(200);
    expect(requireDashboardsAccess).toHaveBeenCalledWith(
      session,
      internalWorkspaceId,
      "readWrite",
      requestId,
      instance
    );
    expect(updateChartRow).toHaveBeenCalledWith(
      chartId,
      { name: "Renamed", config: { showLegend: false } },
      undefined
    );
    const chart = await dataOf(response);
    expect(chart).toMatchObject({ name: "Renamed" });
    expect(auditLog).toMatchObject({
      targetId: chartId,
      organizationId,
      oldObject: { name: "NPS by month" },
      newObject: chart,
    });
  });

  test("writes a query only while the chart has the type it was checked for", async () => {
    vi.mocked(updateChartRow).mockRejectedValueOnce(prismaError("P2025"));
    const response = await update({ query: { measures: ["FeedbackRecords.count"] } });
    expect(response.status).toBe(409);
    expect((await problemOf(response)).detail).toContain("changed meanwhile");
  });

  test("writes a validated query and a new type", async () => {
    await update({ type: "pie", query: { measures: ["FeedbackRecords.count"], limit: 10 } });

    expect(updateChartRow).toHaveBeenCalledWith(
      chartId,
      { type: "pie", query: { measures: ["FeedbackRecords.count"], limit: 10 } },
      { type: rowOf().type }
    );
  });

  test("refuses an empty update with 400 naming the body", async () => {
    const response = await update({});

    expect(response.status).toBe(400);
    expect((await problemOf(response)).invalid_params?.map((param) => param.name)).toEqual(["body"]);
    expect(updateChartRow).not.toHaveBeenCalled();
  });

  test("refuses an invalid query with 422 and writes nothing", async () => {
    const response = await update({ name: "Renamed", query: { measures: ["FeedbackRecords.tenantId"] } });

    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params?.map((param) => param.name)).toEqual([
      "query.measures[0]",
    ]);
    expect(updateChartRow).not.toHaveBeenCalled();
  });

  test("refuses switching to matrix before the upgrade finished", async () => {
    vi.mocked(isNewReleaseWorkEnabled).mockResolvedValue(false);

    const response = await update({ type: "matrix" });

    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params?.map((param) => param.name)).toEqual(["type"]);
    expect(updateChartRow).not.toHaveBeenCalled();
  });

  test("switches to a Response table only with its new query, and back only with a chart query (ENG-8564)", async () => {
    const alone = await update({ type: "response_table" });
    expect(alone.status).toBe(422);
    expect((await problemOf(alone)).invalid_params?.map((param) => param.name)).toEqual(["type"]);
    expect((await update({ type: "response_table", query: { ...VALID_QUERY } })).status).toBe(422);
    expect(updateChartRow).not.toHaveBeenCalled();

    expect((await update({ type: "response_table", query: TABLE_QUERY })).status).toBe(200);
    expect(updateChartRow).toHaveBeenCalledWith(
      chartId,
      { type: "response_table", query: TABLE_QUERY },
      { type: rowOf().type }
    );

    vi.mocked(getChartResourceRow).mockResolvedValue(rowOf({ type: "response_table", query: TABLE_QUERY }));
    expect((await update({ type: "bar" })).status).toBe(422);
    // Its query is checked as a table's without the type being sent again.
    expect((await update({ query: VALID_QUERY })).status).toBe(422);
    expect((await update({ query: TABLE_QUERY })).status).toBe(200);
  });

  test("switches to Key drivers with the stored query only when that is a score by topic (ENG-8565)", async () => {
    const DRIVERS = { measures: ["FeedbackRecords.npsScore"], dimensions: ["FeedbackRecords.responseTopic"] };
    const alone = await update({ type: "key_drivers" });
    expect(alone.status).toBe(422);
    expect((await problemOf(alone)).invalid_params?.map((param) => param.name)).toEqual(["type"]);
    const refused = await update({ type: "key_drivers", query: { ...DRIVERS, limit: 5 } });
    expect((await problemOf(refused)).invalid_params?.map((param) => param.name)).toEqual(["query.limit"]);
    expect(updateChartRow).not.toHaveBeenCalled();

    // Reads hold it to the same rules, so a limit left in the stored query would leave the chart unreadable.
    vi.mocked(getChartResourceRow).mockResolvedValue(rowOf({ type: "bar", query: { ...DRIVERS, limit: 5 } }));
    expect((await update({ type: "key_drivers" })).status).toBe(422);
    expect(updateChartRow).not.toHaveBeenCalled();

    vi.mocked(getChartResourceRow).mockResolvedValue(rowOf({ type: "bar", query: DRIVERS }));
    expect((await update({ type: "key_drivers" })).status).toBe(200);
    // Checked with the stored query, so it holds only for that one.
    expect(updateChartRow).toHaveBeenCalledWith(
      chartId,
      { type: "key_drivers" },
      { type: "bar", query: DRIVERS }
    );
    vi.mocked(getChartResourceRow).mockResolvedValue(rowOf({ type: "key_drivers", query: DRIVERS }));
    expect((await update({ query: { ...VALID_QUERY } })).status).toBe(422);
    // Its query is an ordinary chart query, so any chart but a Response table can show it.
    expect((await update({ type: "bar" })).status).toBe(200);
  });

  test("answers a chart that does not exist, or is not the caller's, with 403", async () => {
    vi.mocked(getChartResourceRow).mockResolvedValueOnce(null);
    expect((await update({ name: "Renamed" })).status).toBe(403);

    vi.mocked(requireDashboardsAccess).mockResolvedValueOnce(
      problemForbidden(requestId, undefined, instance)
    );
    expect((await update({ name: "Renamed" })).status).toBe(403);

    expect(updateChartRow).not.toHaveBeenCalled();
  });

  test("maps a taken name to 409, a chart deleted meanwhile to 403, and anything else to 500", async () => {
    vi.mocked(updateChartRow).mockRejectedValueOnce(prismaError("P2002"));
    const taken = await update({ name: "Taken" });
    expect(taken.status).toBe(409);
    expect((await problemOf(taken)).code).toBe("conflict");

    vi.mocked(updateChartRow).mockRejectedValueOnce(prismaError("P2025"));
    const gone = await update({ name: "Renamed" });
    expect(gone.status).toBe(403);
    expect((await problemOf(gone)).code).toBe("forbidden");

    vi.mocked(updateChartRow).mockRejectedValueOnce(new Error("boom"));
    expect((await update({ name: "Renamed" })).status).toBe(500);
  });
});

describe("deleteV3Chart", () => {
  const remove = (auditLog?: TV3AuditLog) =>
    deleteV3Chart({ chartId, authentication: session, requestId, instance, auditLog });

  test("needs write access to the chart's Feedback Dataset while it is assigned, and deletes nothing without it", async () => {
    vi.mocked(isFeedbackDatasetGrantable).mockResolvedValue(true);
    vi.mocked(refuseUnlessFeedbackDatasetAccess).mockResolvedValueOnce(
      problemForbidden(requestId, "You are not authorized to use this Feedback Dataset", instance)
    );

    expect((await remove()).status).toBe(403);
    expect(isFeedbackDatasetGrantable).toHaveBeenCalledWith(datasetId, internalWorkspaceId);
    expect(refuseUnlessFeedbackDatasetAccess).toHaveBeenCalledWith(
      session,
      expect.objectContaining({ workspaceId: internalWorkspaceId }),
      datasetId,
      "readWrite",
      requestId,
      instance
    );
    expect(deleteChartRow).not.toHaveBeenCalled();
  });

  test("deletes a chart whose dataset was unassigned with workspace write alone, so it can be cleaned up", async () => {
    vi.mocked(isFeedbackDatasetGrantable).mockResolvedValue(false);
    vi.mocked(deleteChartRow).mockResolvedValue({ kind: "deleted" });

    expect((await remove()).status).toBe(204);
    expect(refuseUnlessFeedbackDatasetAccess).not.toHaveBeenCalled();
  });

  test("deletes a chart on no dashboard with 204, audited", async () => {
    vi.mocked(deleteChartRow).mockResolvedValue({ kind: "deleted" });
    const auditLog = {} as TV3AuditLog;

    const response = await remove(auditLog);

    expect(response.status).toBe(204);
    expect(requireDashboardsAccess).toHaveBeenCalledWith(
      session,
      internalWorkspaceId,
      "readWrite",
      requestId,
      instance
    );
    expect(deleteChartRow).toHaveBeenCalledWith(chartId);
    expect(auditLog).toMatchObject({ targetId: chartId, organizationId, oldObject: { id: chartId } });
  });

  test("refuses a chart still on dashboards with 409 chart_in_use naming them, unaudited", async () => {
    const dashboards = [
      { id: "cldb000000000000000000001", name: "Alpha" },
      { id: "cldb000000000000000000002", name: "Beta" },
    ];
    vi.mocked(deleteChartRow).mockResolvedValue({ kind: "inUse", dashboards });
    const auditLog = {} as TV3AuditLog;

    const response = await remove(auditLog);

    expect(response.status).toBe(409);
    expect(await problemOf(response)).toMatchObject({ code: "chart_in_use", details: { dashboards } });
    expect(auditLog).toEqual({});
  });

  test("answers a chart deleted since it was loaded with 403", async () => {
    vi.mocked(deleteChartRow).mockResolvedValue({ kind: "gone" });

    const response = await remove();

    expect(response.status).toBe(403);
    expect((await problemOf(response)).code).toBe("forbidden");
  });

  test("deletes nothing for a caller without write access", async () => {
    vi.mocked(requireDashboardsAccess).mockResolvedValue(problemForbidden(requestId, undefined, instance));

    expect((await remove()).status).toBe(403);
    expect(deleteChartRow).not.toHaveBeenCalled();
  });

  test("maps a failed delete to 500", async () => {
    vi.mocked(deleteChartRow).mockRejectedValue(new Error("boom"));

    expect((await remove()).status).toBe(500);
  });
});
