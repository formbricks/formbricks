import { beforeEach, describe, expect, test, vi } from "vitest";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import { getNumericEmbeddedFields } from "@/modules/ee/analysis/dashboards/lib/embedded-field-types";
import { getDatasetChartFields } from "@/modules/ee/analysis/lib/dataset-chart-fields";
import { getEmbeddedMemberName } from "@/modules/ee/analysis/lib/embedded-member-name";
import { authorizeDashboardRead } from "./chart-data-operations";
import { refuseUnlessDashboardDatasetReadable } from "./dashboard-read-access";
import { listV3DashboardFilterFields } from "./filter-fields-operations";
import { getDashboardChartsRow } from "./service";

/**
 * The dashboard-bound filter-field list with its collaborators faked: whose keys it lists (the datasets of
 * the dashboard's charts, each read once), how it merges a key several datasets share, and what it refuses.
 */

vi.mock("server-only", () => ({}));
vi.mock("./service", () => ({
  getDashboardChartsRow: vi.fn(),
  keepChartsOnPages: <TRow>(row: TRow) => row,
}));
vi.mock("./dashboard-read-access", () => ({
  keepChartsOfReadableDatasets: vi.fn(<TRow>(row: TRow) => Promise.resolve(row)),
  refuseUnlessDashboardDatasetReadable: vi.fn(),
  refuseUnlessDashboardOpenable: vi.fn(() => Promise.resolve(null)),
  getReadablePageIdsCached: vi.fn(() => Promise.resolve(new Set(["page"]))),
}));
vi.mock("@/modules/ee/dashboard-access/lib/viewer-data-access", () => ({
  getViewerAccessClaimForDataset: vi.fn(() => Promise.resolve(null)),
}));

vi.mock("./chart-data-operations", () => ({
  authorizeDashboardRead: vi.fn(),
}));
vi.mock("@/app/api/v3/lib/auth", () => ({ getV3AuthorizationActor: vi.fn() }));
vi.mock("@/modules/ee/analysis/lib/dataset-chart-fields", () => ({ getDatasetChartFields: vi.fn() }));
vi.mock("@/modules/ee/analysis/dashboards/lib/embedded-field-types", () => ({
  getNumericEmbeddedFields: vi.fn(),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() })) },
}));

const DASHBOARD_ID = "cldb000000000000000000001";
const DS_A = "clds000000000000000000001";
const DS_B = "clds000000000000000000002";
const DS_C = "clds000000000000000000003";
const ACCESS = { workspaceId: "clws000000000000000000001", organizationId: "clor000000000000000000001" };
const context = {
  authentication: { user: { id: "user_1" } } as never,
  requestId: "req",
  instance: "/api/v3/dashboards",
};

const fieldOf = (key: string) => ({ name: getEmbeddedMemberName(key), key });
const rowWith = (datasetIds: string[]) => ({
  id: DASHBOARD_ID,
  workspaceId: ACCESS.workspaceId,
  updatedAt: new Date("2026-11-02T00:00:00Z"),
  filters: [],
  widgets: datasetIds.map((feedbackDirectoryId, n) => ({
    chart: { id: `chart${n}`, type: "bar", query: {}, feedbackDirectoryId, updatedAt: new Date() },
  })),
});

const list = () => listV3DashboardFilterFields({ dashboardId: DASHBOARD_ID, ...context });
const bodyOf = async (response: Response) =>
  (await response.json()) as { data: { fields: unknown[]; topicFields: unknown[] } };
const ACTIVE_TOPICS = { status: "active", labels: { topics: ["Billing"], subtopics: [] } } as const;

describe("listV3DashboardFilterFields", () => {
  beforeEach(() => {
    vi.mocked(getDashboardChartsRow).mockReset();
    vi.mocked(authorizeDashboardRead).mockReset().mockResolvedValue(ACCESS);
    vi.mocked(refuseUnlessDashboardDatasetReadable).mockReset().mockResolvedValue(null);
    vi.mocked(getNumericEmbeddedFields).mockReset().mockResolvedValue(new Set());
    vi.mocked(getV3AuthorizationActor)
      .mockReset()
      .mockReturnValue({ type: "user", id: "user_1" } as never);
    vi.mocked(getDatasetChartFields)
      .mockReset()
      .mockImplementation(({ datasetId }) =>
        Promise.resolve({
          topics: { status: "inactive" },
          embeddedFields:
            datasetId === DS_A ? [fieldOf("Tier"), fieldOf("Plan")] : [fieldOf("Plan"), fieldOf("Region")],
        })
      );
  });

  test("lists the keys of the dashboard's charts' datasets once each, in key order, each dataset read once", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(rowWith([DS_A, DS_B, DS_A]) as never);

    const response = await list();

    expect(response.status).toBe(200);
    expect((await bodyOf(response)).data.fields).toEqual([
      { ...fieldOf("Plan"), label: "Plan", type: "string" },
      { ...fieldOf("Region"), label: "Region", type: "string" },
      { ...fieldOf("Tier"), label: "Tier", type: "string" },
    ]);
    expect(getDatasetChartFields).toHaveBeenCalledTimes(2);
    expect(getDatasetChartFields).toHaveBeenCalledWith(
      { datasetId: DS_A, ...ACCESS, actor: { type: "user", id: "user_1" } },
      { withTopics: true }
    );
  });

  test("leaves out a dataset the caller cannot read through the dashboard, without naming its keys", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(rowWith([DS_A, DS_C]) as never);
    vi.mocked(refuseUnlessDashboardDatasetReadable).mockImplementation((_access, datasetId) =>
      Promise.resolve(datasetId === DS_C ? new Response(null, { status: 403 }) : null)
    );

    const response = await list();

    expect(response.status).toBe(200);
    expect((await bodyOf(response)).data.fields).toEqual([
      { ...fieldOf("Plan"), label: "Plan", type: "string" },
      { ...fieldOf("Tier"), label: "Tier", type: "string" },
    ]);
    expect(getDatasetChartFields).toHaveBeenCalledTimes(1);
  });

  test("types a key that is a number on the dashboard, read once over all of its charts' datasets", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(rowWith([DS_A, DS_B, DS_A]) as never);
    vi.mocked(getNumericEmbeddedFields).mockResolvedValue(new Set([fieldOf("Tier").name]));

    const { fields } = (await bodyOf(await list())).data;

    expect(fields).toContainEqual({ ...fieldOf("Tier"), label: "Tier", type: "number" });
    expect(fields).toContainEqual({ ...fieldOf("Plan"), label: "Plan", type: "string" });
    expect(getNumericEmbeddedFields).toHaveBeenCalledTimes(1);
    expect(getNumericEmbeddedFields).toHaveBeenCalledWith(ACCESS.workspaceId, [DS_A, DS_B]);
  });

  test("offers the four topic fields when a chart's dataset has an active taxonomy, asking each dataset once (ENG-6990)", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(rowWith([DS_A, DS_B, DS_A]) as never);
    vi.mocked(getDatasetChartFields).mockImplementation(({ datasetId }) =>
      Promise.resolve({
        embeddedFields: [],
        topics: datasetId === DS_B ? ACTIVE_TOPICS : { status: "inactive" },
      })
    );

    const { topicFields } = (await bodyOf(await list())).data;

    expect(topicFields).toEqual([
      { name: "FeedbackRecords.topic", label: "Topic" },
      { name: "FeedbackRecords.subtopic", label: "Subtopic" },
      { name: "FeedbackRecords.responseTopic", label: "Response topic" },
      { name: "FeedbackRecords.responseSubtopic", label: "Response subtopic" },
    ]);
    expect(getDatasetChartFields).toHaveBeenCalledTimes(2);
  });

  test.each(["inactive", "forbidden", "unavailable"] as const)(
    "offers no topic field when the taxonomy is %s",
    async (status) => {
      vi.mocked(getDashboardChartsRow).mockResolvedValue(rowWith([DS_A]) as never);
      vi.mocked(getDatasetChartFields).mockResolvedValue({ embeddedFields: [], topics: { status } });

      expect((await bodyOf(await list())).data.topicFields).toEqual([]);
    }
  );

  test("does not ask for the topics of a dataset the caller cannot read through the dashboard", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(rowWith([DS_C]) as never);
    vi.mocked(refuseUnlessDashboardDatasetReadable).mockResolvedValue(new Response(null, { status: 403 }));
    vi.mocked(getDatasetChartFields).mockResolvedValue({ embeddedFields: [], topics: ACTIVE_TOPICS });

    expect((await bodyOf(await list())).data.topicFields).toEqual([]);
    expect(getDatasetChartFields).not.toHaveBeenCalled();
  });

  test("answers an empty list for a dashboard with no charts", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(rowWith([]) as never);

    const response = await list();

    expect((await bodyOf(response)).data.fields).toEqual([]);
    expect(getDatasetChartFields).not.toHaveBeenCalled();
  });

  test("refuses an unknown dashboard and a caller the dashboard read refuses, before reading any keys", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValueOnce(null);
    expect((await list()).status).toBe(403);
    expect(authorizeDashboardRead).not.toHaveBeenCalled();

    vi.mocked(getDashboardChartsRow).mockResolvedValue(rowWith([DS_A]) as never);
    vi.mocked(authorizeDashboardRead).mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect((await list()).status).toBe(403);
    expect(getDatasetChartFields).not.toHaveBeenCalled();
  });

  test("answers 401 without an actor, and maps a thrown error instead of throwing", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(rowWith([DS_A]) as never);
    vi.mocked(getV3AuthorizationActor).mockReturnValueOnce(null);
    expect((await list()).status).toBe(401);

    vi.mocked(getDatasetChartFields).mockRejectedValueOnce(new Error("boom"));
    expect((await list()).status).toBe(500);
  });
});
