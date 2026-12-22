import {
  COUNT,
  SOURCE,
  SOURCE_FILTER,
  chartOf,
  list,
  rowWith,
  settleMock,
} from "./__mocks__/filter-values-operations-setup";
import { describe, expect, test, vi } from "vitest";
import { holdChartQuerySlot } from "@/app/api/v3/charts/lib/data-operations";
import {
  applyV3OperationRateLimit,
  getV3RateLimitPrincipal,
  reserveV3OperationRateLimit,
} from "@/app/api/v3/lib/operation-rate-limit";
import { cache } from "@/lib/cache";
import { executeTenantScopedQuery } from "@/modules/ee/analysis/api/lib/cube-client";
import { getEmbeddedKeysForQuery } from "@/modules/ee/analysis/lib/dataset-embedded-keys";
import { getDashboardChartsRow } from "./service";

describe("what a list costs", () => {
  const DS = (n: number) => `clds${String(n).padStart(21, "0")}`;
  const topN = (n: number, datasetId = DS(1)) =>
    chartOf(n, { measures: [COUNT], dimensions: ["FeedbackRecords.metadataCountry"], limit: 5 }, datasetId);
  const LIST = { values: [{ value: "Web" }], hasMore: false };

  test("the default API budget is charged before the cache is read, so a cached list is charged too", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(rowWith([chartOf(1, { measures: [COUNT] })]) as never);
    vi.mocked(cache.get).mockResolvedValue({ ok: true, data: LIST } as never);

    expect((await list(SOURCE_FILTER.id)).status).toBe(200);
    expect(vi.mocked(applyV3OperationRateLimit).mock.calls[0][0]).toMatchObject({
      config: expect.objectContaining({ namespace: "api:v3" }),
    });
    expect(vi.mocked(applyV3OperationRateLimit).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(cache.get).mock.invocationCallOrder[0]
    );
    expect(reserveV3OperationRateLimit).not.toHaveBeenCalled();

    vi.mocked(applyV3OperationRateLimit).mockResolvedValueOnce(new Response(null, { status: 429 }));
    vi.mocked(cache.get).mockClear();
    expect((await list(SOURCE_FILTER.id)).status).toBe(429);
    expect(cache.get).not.toHaveBeenCalled();
  });

  test("a miss reserves one chart-query unit per Cube query it may run, and gives back the rest", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(
      rowWith([
        chartOf(1, { measures: [COUNT] }, DS(1)),
        chartOf(2, { measures: [COUNT] }, DS(2)),
        topN(3),
      ]) as never
    );
    // The top-N chart shows no group, so its second step never runs.
    expect((await list(SOURCE_FILTER.id)).status).toBe(200);

    expect(vi.mocked(reserveV3OperationRateLimit).mock.calls[0][0]).toMatchObject({
      config: expect.objectContaining({ namespace: "api:v3:charts:queries" }),
      requested: 4,
    });
    expect(executeTenantScopedQuery).toHaveBeenCalledTimes(3);
    expect(settleMock).toHaveBeenCalledWith(3);
  });

  test("a spent chart-query budget answers 429 before Cube", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(rowWith([chartOf(1, { measures: [COUNT] })]) as never);
    vi.mocked(reserveV3OperationRateLimit).mockResolvedValueOnce({
      refused: new Response(null, { status: 429 }),
    });

    expect((await list(SOURCE_FILTER.id)).status).toBe(429);
    expect(executeTenantScopedQuery).not.toHaveBeenCalled();
  });

  test("two requests for the same list at once run its Cube queries once", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(
      rowWith([chartOf(1, { measures: [COUNT] }, DS(1)), chartOf(2, { measures: [COUNT] }, DS(2))]) as never
    );
    vi.mocked(executeTenantScopedQuery).mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return [{ [SOURCE]: "Web" }] as never;
    });

    const [first, second] = await Promise.all([list(SOURCE_FILTER.id), list(SOURCE_FILTER.id)]);

    expect([first.status, second.status]).toEqual([200, 200]);
    expect(await second.json()).toEqual(await first.json());
    expect(executeTenantScopedQuery).toHaveBeenCalledTimes(2);
  });

  test("two principals asking for the same list at once each reserve their own budget", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(
      rowWith([chartOf(1, { measures: [COUNT] }, DS(1)), chartOf(2, { measures: [COUNT] }, DS(2))]) as never
    );
    vi.mocked(executeTenantScopedQuery).mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return [{ [SOURCE]: "Web" }] as never;
    });
    vi.mocked(getV3RateLimitPrincipal)
      .mockReturnValueOnce("clus000000000000000000001")
      .mockReturnValueOnce("clus000000000000000000002");

    const [first, second] = await Promise.all([list(SOURCE_FILTER.id), list(SOURCE_FILTER.id)]);

    expect([first.status, second.status]).toEqual([200, 200]);
    expect(reserveV3OperationRateLimit).toHaveBeenCalledTimes(2);
  });

  test("while another instance builds the list, its cached result is waited for instead of asking Cube", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(rowWith([chartOf(1, { measures: [COUNT] })]) as never);
    vi.mocked(cache.tryLock).mockResolvedValue({ ok: true, data: false } as never);
    vi.mocked(cache.get)
      .mockResolvedValueOnce({ ok: true, data: null } as never)
      .mockResolvedValueOnce({ ok: true, data: null } as never)
      .mockResolvedValue({ ok: true, data: LIST } as never);

    const response = await list(SOURCE_FILTER.id);

    expect(response.status).toBe(200);
    expect(((await response.json()) as { data: unknown }).data).toEqual(LIST);
    expect(executeTenantScopedQuery).not.toHaveBeenCalled();
  });

  test("at most five of one list's Cube queries run at once, merged and bounded together", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(
      rowWith([
        ...[1, 2, 3, 4].map((n) => chartOf(n, { measures: [COUNT] }, DS(n))),
        ...[5, 6, 7, 8].map((n) => topN(n, DS(n))),
      ]) as never
    );
    let running = 0;
    let most = 0;
    vi.mocked(executeTenantScopedQuery).mockImplementation(async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return [] as never;
    });

    expect((await list(SOURCE_FILTER.id)).status).toBe(200);
    expect(executeTenantScopedQuery).toHaveBeenCalledTimes(8);
    expect(most).toBe(5);
  });
});

describe("in-flight chart query slots", () => {
  const DS = (n: number) => `clds${String(n).padStart(21, "0")}`;

  test("each Cube query holds its own slot while it runs, not one slot for the whole list", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(
      rowWith([1, 2, 3].map((n) => chartOf(n, { measures: [COUNT] }, DS(n)))) as never
    );
    let inSlot = 0;
    vi.mocked(holdChartQuerySlot).mockImplementation(async (_context, run) => {
      inSlot += 1;
      try {
        return { value: await run() };
      } finally {
        inSlot -= 1;
      }
    });
    const slotsHeldByQuery: number[] = [];
    vi.mocked(executeTenantScopedQuery).mockImplementation(() => {
      slotsHeldByQuery.push(inSlot);
      return Promise.resolve([] as never);
    });

    expect((await list(SOURCE_FILTER.id)).status).toBe(200);
    expect(holdChartQuerySlot).toHaveBeenCalledTimes(3);
    expect(executeTenantScopedQuery).toHaveBeenCalledTimes(3);
    // Every query ran inside a slot taken for it.
    expect(slotsHeldByQuery.every((held) => held >= 1)).toBe(true);
  });

  test("a query finding every slot taken stops the list with 429, uncached, settling only the queries run", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(
      rowWith([1, 2].map((n) => chartOf(n, { measures: [COUNT] }, DS(n)))) as never
    );
    vi.mocked(executeTenantScopedQuery).mockResolvedValue([] as never);
    vi.mocked(holdChartQuerySlot)
      .mockImplementationOnce(async (_context, run) => ({ value: await run() }))
      .mockResolvedValueOnce({ refused: new Response(null, { status: 429 }) });

    expect((await list(SOURCE_FILTER.id)).status).toBe(429);
    expect(executeTenantScopedQuery).toHaveBeenCalledTimes(1);
    expect(settleMock).toHaveBeenCalledWith(1);
    expect(cache.set).not.toHaveBeenCalled();
  });

  test("a list answered from the cache, or waited for from another instance, takes no slot", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(rowWith([chartOf(1, { measures: [COUNT] })]) as never);
    vi.mocked(cache.get).mockResolvedValue({ ok: true, data: { values: [], hasMore: false } } as never);

    expect((await list(SOURCE_FILTER.id)).status).toBe(200);
    expect(holdChartQuerySlot).not.toHaveBeenCalled();
  });
});

describe("the embedded keys of a list's Cube tokens", () => {
  test("are resolved once per dataset for the whole list, and passed to every query", async () => {
    const topN = (n: number) =>
      chartOf(n, { measures: [COUNT], dimensions: ["FeedbackRecords.metadataCountry"], limit: 5 });
    vi.mocked(getDashboardChartsRow).mockResolvedValue(
      rowWith([chartOf(1, { measures: [COUNT] }), topN(2), topN(3), topN(4)]) as never
    );

    expect((await list(SOURCE_FILTER.id)).status).toBe(200);

    expect(executeTenantScopedQuery).toHaveBeenCalledTimes(4);
    expect(getEmbeddedKeysForQuery).toHaveBeenCalledTimes(1);
    for (const [call] of vi.mocked(executeTenantScopedQuery).mock.calls) {
      expect(call.embeddedKeys).toEqual(["Plan"]);
    }
  });
});
