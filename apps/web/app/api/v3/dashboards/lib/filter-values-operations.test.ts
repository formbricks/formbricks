import {
  COUNT,
  SCORE_FILTER,
  SOURCE,
  SOURCE_FILTER,
  TEXT_FILTER,
  chartOf,
  filterId,
  list,
  rowWith,
} from "./__mocks__/filter-values-operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { requireDashboardsAccess } from "@/app/api/v3/lib/dashboards-access";
import { cache } from "@/lib/cache";
import { executeTenantScopedQuery } from "@/modules/ee/analysis/api/lib/cube-client";
import { resolveDatasetValueLabels } from "@/modules/ee/analysis/charts/lib/option-grouping";
import { MAX_DASHBOARD_FILTER_PICKS_CHARS } from "@/modules/ee/analysis/dashboards/lib/dashboard-filter-picks";
import { encodeFilterRule } from "@/modules/ee/analysis/dashboards/lib/dashboard-filter-rules";
import type { TDashboardFilter } from "@/modules/ee/analysis/dashboards/lib/dashboard-filters";
import { getDatasetFieldMatcher } from "@/modules/ee/analysis/dashboards/lib/dataset-fields";
import { refuseUnlessDashboardDatasetReadable } from "./dashboard-read-access";
import { MAX_FILTER_VALUE_QUERIES } from "./filter-values-operations";
import { getDashboardChartsRow } from "./service";

const problemOf = async (response: Response) =>
  (await response.json()) as { invalid_params?: { name: string; reason: string }[] };

describe("refused before Cube", () => {
  test("a filter on free text takes a typed value: no list, 422 (C1)", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(rowWith([chartOf(1, { measures: [COUNT] })]) as never);

    const response = await list(TEXT_FILTER.id);

    expect(response.status).toBe(422);
    expect(executeTenantScopedQuery).not.toHaveBeenCalled();
  });

  test("picks over the total budget answer 422 naming it (C9)", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(rowWith([chartOf(1, { measures: [COUNT] })]) as never);
    const long = "x".repeat(1000);

    const response = await list(SOURCE_FILTER.id, {
      [`picks[${TEXT_FILTER.id}]`]: [long, long, long, long, "x"],
    });

    expect(response.status).toBe(422);
    const problem = JSON.stringify(await problemOf(response));
    expect(problem).toContain(`at most ${MAX_DASHBOARD_FILTER_PICKS_CHARS} characters`);
    expect(problem).not.toContain("MAX_DASHBOARD_FILTER_PICKS_CHARS");
    expect(MAX_DASHBOARD_FILTER_PICKS_CHARS).toBe(4000);
    expect(executeTenantScopedQuery).not.toHaveBeenCalled();
  });

  test("a pick its field cannot hold answers 422 naming the pick, not 502 from Cube (C6)", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(rowWith([chartOf(1, { measures: [COUNT] })]) as never);

    const response = await list(SOURCE_FILTER.id, { [`picks[${SCORE_FILTER.id}]`]: "seven" });

    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params?.[0].name).toBe(`picks[${SCORE_FILTER.id}]`);
    expect(executeTenantScopedQuery).not.toHaveBeenCalled();
  });

  test(`more than MAX_FILTER_VALUE_QUERIES Cube queries for one list answer 422 naming the number (C8)`, async () => {
    const topN = (n: number) => chartOf(n, { measures: [COUNT], dimensions: [SOURCE], limit: 5 });
    // Each top-N chart takes up to two queries.
    const atCap = Array.from({ length: MAX_FILTER_VALUE_QUERIES / 2 }, (_, i) => topN(i));
    vi.mocked(getDashboardChartsRow).mockResolvedValue(rowWith(atCap) as never);
    expect((await list(SOURCE_FILTER.id)).status).toBe(200);

    vi.mocked(getDashboardChartsRow).mockResolvedValue(rowWith([...atCap, topN(99)]) as never);
    vi.mocked(executeTenantScopedQuery).mockClear();
    const response = await list(SOURCE_FILTER.id);
    expect(response.status).toBe(422);
    const problem = JSON.stringify(await problemOf(response));
    expect(problem).toContain(`more than ${MAX_FILTER_VALUE_QUERIES} queries`);
    // The reason is shown to people: it names the number, never the code constant.
    expect(problem).not.toContain("MAX_FILTER_VALUE_QUERIES");
    expect(executeTenantScopedQuery).not.toHaveBeenCalled();
  });
});

describe("the dashboard's locked filters", () => {
  test("one that no longer reads refuses the list with 500 naming the dashboard, never lists it wider", async () => {
    // Locked with no values: left out, the list would offer every source instead of none of them.
    vi.mocked(getDashboardChartsRow).mockResolvedValue(
      rowWith(
        [chartOf(1, { measures: [COUNT] })],
        [{ ...SOURCE_FILTER, id: "clfi000000000000000000001" }]
      ) as never
    );

    const response = await list(SOURCE_FILTER.id);

    expect(response.status).toBe(500);
    expect(((await response.json()) as { detail: string }).detail).toContain("cldb000000000000000000001");
    expect(executeTenantScopedQuery).not.toHaveBeenCalled();
  });

  test("the lock on the very filter a list is for binds everyone but an editor, who is changing it", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(
      rowWith(
        [chartOf(1, { measures: [COUNT] })],
        [
          { ...SOURCE_FILTER, id: "clfi000000000000000000001", values: ["Trip survey"] },
          { ...SCORE_FILTER, id: "clfi000000000000000000002", values: ["7"] },
        ]
      ) as never
    );
    const lockedValuesRead = async (access: unknown) => {
      vi.mocked(requireDashboardsAccess).mockResolvedValue(access as never);
      vi.mocked(executeTenantScopedQuery).mockClear();
      expect((await list(SOURCE_FILTER.id)).status).toBe(200);
      const sent = JSON.stringify(vi.mocked(executeTenantScopedQuery).mock.calls[0][0].query.filters);
      return [sent.includes("Trip survey"), sent.includes('"7"')];
    };
    expect(await lockedValuesRead(new Response(null, { status: 403 }))).toEqual([true, true]);
    expect(await lockedValuesRead({ workspaceId: "clws000000000000000000001" })).toEqual([false, true]);
    expect(vi.mocked(requireDashboardsAccess).mock.calls[0][2]).toBe("readWrite");
  });
});

describe("the cache key (S7)", () => {
  const keyFor = async (updatedAt: Date) => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(
      rowWith([chartOf(1, { measures: [COUNT] }, undefined, updatedAt)]) as never
    );
    vi.mocked(cache.get).mockClear();
    await list(SOURCE_FILTER.id);
    return vi.mocked(cache.get).mock.calls[0][0];
  };

  test("moves when a widget's chart is edited, though the dashboard itself is not", async () => {
    const before = await keyFor(new Date("2026-11-01T00:00:00Z"));
    expect(await keyFor(new Date("2026-11-01T00:00:00Z"))).toBe(before);
    expect(await keyFor(new Date("2026-11-03T00:00:00Z"))).not.toBe(before);
  });

  test("moves with the field a request's filter id names, so one field's list never answers another's", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(rowWith([chartOf(1, { measures: [COUNT] })]) as never);
    const keyOf = async (field: string) => {
      vi.mocked(cache.get).mockClear();
      await list(SOURCE_FILTER.id, { [`filter[${SOURCE_FILTER.id}]`]: `equals:${field}` });
      return vi.mocked(cache.get).mock.calls[0][0];
    };
    expect(await keyOf("FeedbackRecords.language")).not.toBe(await keyOf("FeedbackRecords.sourceName"));
  });
});

describe("checking the datasets (C8)", () => {
  test("asks for every dataset with the field at once, not one after another", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(
      rowWith([
        chartOf(1, { measures: [COUNT] }, "clds000000000000000000001"),
        chartOf(2, { measures: [COUNT] }, "clds000000000000000000002"),
      ]) as never
    );
    let pending = 0;
    let most = 0;
    vi.mocked(refuseUnlessDashboardDatasetReadable).mockImplementation(async () => {
      pending += 1;
      most = Math.max(most, pending);
      await new Promise((resolve) => setTimeout(resolve, 5));
      pending -= 1;
      return null;
    });

    expect((await list(SOURCE_FILTER.id)).status).toBe(200);
    expect(most).toBe(2);
  });

  test("reads no dataset's embedded keys until every widget's dataset is found readable", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(
      rowWith([
        chartOf(1, { measures: [COUNT] }, "clds000000000000000000001"),
        chartOf(2, { measures: [COUNT] }, "clds000000000000000000002"),
      ]) as never
    );
    const order: string[] = [];
    vi.mocked(refuseUnlessDashboardDatasetReadable).mockImplementation((_access, datasetId) => {
      order.push(`authorize:${datasetId}`);
      return Promise.resolve(null);
    });
    vi.mocked(getDatasetFieldMatcher).mockImplementation(({ datasetId }) => {
      order.push(`keys:${datasetId}`);
      return Promise.resolve(() => true);
    });

    expect((await list(SOURCE_FILTER.id)).status).toBe(200);
    expect(order.slice(0, 2).sort()).toEqual([
      "authorize:clds000000000000000000001",
      "authorize:clds000000000000000000002",
    ]);
    expect(order.slice(2).sort()).toEqual([
      "keys:clds000000000000000000001",
      "keys:clds000000000000000000002",
    ]);
  });

  test("a dataset the caller may not read refuses the list before any key of any dataset is read", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(
      rowWith([
        chartOf(1, { measures: [COUNT] }, "clds000000000000000000001"),
        chartOf(2, { measures: [COUNT] }, "clds000000000000000000002"),
      ]) as never
    );
    // The unreadable dataset lacks the field: it is refused all the same, as nobody asked whether it has it.
    vi.mocked(getDatasetFieldMatcher).mockResolvedValue(() => false);
    vi.mocked(refuseUnlessDashboardDatasetReadable).mockImplementation((_access, datasetId) =>
      Promise.resolve(datasetId === "clds000000000000000000002" ? new Response(null, { status: 403 }) : null)
    );

    expect((await list(SOURCE_FILTER.id)).status).toBe(403);
    expect(getDatasetFieldMatcher).not.toHaveBeenCalled();
    expect(executeTenantScopedQuery).not.toHaveBeenCalled();
  });
});

describe("a top-N chart (S6)", () => {
  test("lists only the groups the chart shows: its own query first, then nothing more for its grouped field", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(
      rowWith([
        chartOf(1, { measures: [COUNT], dimensions: [SOURCE], order: [[COUNT, "desc"]], limit: 1 }),
      ]) as never
    );
    vi.mocked(executeTenantScopedQuery).mockResolvedValue([{ [SOURCE]: "Web", [COUNT]: 9 }] as never);

    const response = await list(SOURCE_FILTER.id);

    expect(response.status).toBe(200);
    expect(((await response.json()) as { data: unknown }).data).toEqual({
      values: [{ value: "Web" }],
      hasMore: false,
    });
    expect(executeTenantScopedQuery).toHaveBeenCalledTimes(1);
    expect(vi.mocked(executeTenantScopedQuery).mock.calls[0][0].query).toMatchObject({ limit: 1 });
  });
});

describe("values shown by a label (an answer's option)", () => {
  const OPTION_FILTER: TDashboardFilter = {
    id: filterId(4),
    field: "FeedbackRecords.valueId",
    operator: "equals",
    label: "Option",
  };
  const listOptions = (params: Record<string, string> = {}) =>
    list(OPTION_FILTER.id, { [`filter[${OPTION_FILTER.id}]`]: encodeFilterRule(OPTION_FILTER), ...params });
  const DATASET_A = "clds000000000000000000001";
  const DATASET_B = "clds000000000000000000002";

  beforeEach(() => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(
      rowWith([
        chartOf(1, { measures: [COUNT] }, DATASET_A),
        chartOf(2, { measures: [COUNT] }, DATASET_B),
      ]) as never
    );
    vi.mocked(resolveDatasetValueLabels).mockImplementation((_field, _workspaceId, datasetId) =>
      Promise.resolve<Record<string, string>>(
        datasetId === DATASET_A ? { late: "Late" } : { ontime: "On time" }
      )
    );
  });

  test("gives each value its label from the dashboard's own datasets, in the dashboard's workspace", async () => {
    vi.mocked(executeTenantScopedQuery)
      .mockResolvedValueOnce([
        { "FeedbackRecords.valueId": "late" },
        { "FeedbackRecords.valueId": "raw" },
      ] as never)
      .mockResolvedValueOnce([{ "FeedbackRecords.valueId": "ontime" }] as never);

    const response = await listOptions();

    expect(response.status).toBe(200);
    expect(((await response.json()) as { data: unknown }).data).toEqual({
      values: [{ value: "late", label: "Late" }, { value: "ontime", label: "On time" }, { value: "raw" }],
      hasMore: false,
    });
    expect(vi.mocked(resolveDatasetValueLabels).mock.calls.map((call) => call.slice(1))).toEqual([
      ["clws000000000000000000009", DATASET_A],
      ["clws000000000000000000009", DATASET_B],
    ]);
  });

  test("a search finds a value by its label: Cube is asked for the ids whose label holds it", async () => {
    vi.mocked(executeTenantScopedQuery).mockResolvedValue([] as never);

    await listOptions({ search: "on t" });

    const filters = vi.mocked(executeTenantScopedQuery).mock.calls[0][0].query.filters;
    expect(filters).toContainEqual({
      or: [
        { member: "FeedbackRecords.valueId", operator: "contains", values: ["on t"] },
        { member: "FeedbackRecords.valueId", operator: "equals", values: ["ontime"] },
      ],
    });
  });

  test("a dataset lacking the field gives no labels", async () => {
    vi.mocked(getDatasetFieldMatcher).mockImplementation(({ datasetId }) =>
      Promise.resolve(() => datasetId === DATASET_A)
    );
    vi.mocked(executeTenantScopedQuery).mockResolvedValue([] as never);

    await listOptions();

    expect(vi.mocked(resolveDatasetValueLabels).mock.calls.map(([, , datasetId]) => datasetId)).toEqual([
      DATASET_A,
    ]);
  });

  test("a field whose values are their own labels reads no survey", async () => {
    vi.mocked(executeTenantScopedQuery).mockResolvedValue([] as never);
    await list(SOURCE_FILTER.id);
    expect(resolveDatasetValueLabels).not.toHaveBeenCalled();
  });
});
