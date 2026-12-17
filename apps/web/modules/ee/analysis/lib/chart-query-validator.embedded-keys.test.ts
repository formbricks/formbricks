import { createCubeTransport } from "../api/lib/__mocks__/cube-transport.mock";
import { prisma } from "@/lib/__mocks__/database";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { validateChartQuery } from "./chart-query-validator";
import { getDatasetChartFields } from "./dataset-chart-fields";
import { EMBEDDED_DATA_KEY_DIMENSION } from "./dataset-embedded-keys";
import { getEmbeddedMemberName } from "./embedded-member-name";

const cache = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), tryLock: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/cache", () => ({ cache }));
vi.mock("@/lib/constants", () => ({ AUDIT_LOG_ENABLED: false }));
vi.mock("@/lib/organization/service", () => ({ getOrganization: async () => ({ displayTimeZone: null }) }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEventWithoutRequest: async () => undefined,
}));
vi.mock("../api/lib/cube-config", () => ({
  getCubeApiConfig: () => ({ apiUrl: "https://cube.example.com", token: "fixture", requestId: "request" }),
}));
vi.unmock("crypto");

const cubeWithKeys = async (...keys: string[]) => {
  const { HttpTransport } = await import("@cubejs-client/core");
  const query = {
    measures: ["FeedbackRecords.count"],
    dimensions: [EMBEDDED_DATA_KEY_DIMENSION],
    timeDimensions: [],
  };
  const transport = createCubeTransport({
    queryType: "regularQuery",
    pivotQuery: { ...query, queryType: "regularQuery" },
    results: [
      {
        query,
        annotation: {
          measures: { "FeedbackRecords.count": { type: "number" } },
          dimensions: { [EMBEDDED_DATA_KEY_DIMENSION]: { type: "string" } },
        },
        data: keys.map((key) => ({ [EMBEDDED_DATA_KEY_DIMENSION]: key, "FeedbackRecords.count": "1" })),
      },
    ],
  });
  return vi.spyOn(HttpTransport.prototype, "request").mockImplementation(transport.request);
};

const scope = {
  datasetId: "dataset",
  workspaceId: "workspace",
  organizationId: "organization",
  actor: { type: "user" as const, id: "user" },
};
const query = {
  measures: ["FeedbackRecords.count"],
  dimensions: [getEmbeddedMemberName("tier")],
  filters: [{ member: getEmbeddedMemberName("region"), operator: "equals", values: ["West"] }],
};

const validate = async () =>
  validateChartQuery(query, { dataset: await getDatasetChartFields(scope, { query }) });

describe("chart validation after importing Embedded Data", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.embeddedFieldLabel.findMany.mockResolvedValue([]);
    const stored = new Map<string, unknown>([
      ["fb:analytics:dataset:embedded-keys", { keys: [], refreshedAt: Date.now() - 60_000 }],
      ["fb:analytics:dataset:embedded-key-members", { members: {}, scannedAt: Date.now() - 30_000 }],
    ]);
    cache.get.mockImplementation(async (key: string) => ({ ok: true, data: stored.get(key) }));
    cache.set.mockImplementation(async (key: string, value: unknown) => {
      stored.set(key, value);
      return { ok: true };
    });
    cache.tryLock.mockImplementation(async (key: string) => {
      const acquired = !stored.has(key);
      stored.set(key, true);
      return { ok: true, data: acquired };
    });
  });

  test("accepts a new dimension and filter even when both key scans predate the import", async () => {
    const request = await cubeWithKeys("tier", "region");

    await expect(validate()).resolves.toEqual({ ok: true, query });
    expect(request).toHaveBeenCalledWith("load", expect.objectContaining({ cache: "no-cache" }));
    expect(request).toHaveBeenCalledTimes(1);
  });

  test("rejects only the absent filter and throttles repeated misses", async () => {
    const request = await cubeWithKeys("tier");

    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(validate()).resolves.toEqual({
        ok: false,
        issues: [expect.objectContaining({ name: "query.filters[0].member", code: "invalid_reference" })],
      });
    }
    expect(request).toHaveBeenCalledTimes(1);
  });
});
