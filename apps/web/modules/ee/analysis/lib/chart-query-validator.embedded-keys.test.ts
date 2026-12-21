import { createCubeTransport } from "../api/lib/__mocks__/cube-transport.mock";
import { prisma } from "@/lib/__mocks__/database";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createCacheKey } from "@formbricks/cache";
import { validateChartQuery } from "./chart-query-validator";
import { getDatasetChartFields } from "./dataset-chart-fields";
import {
  EMBEDDED_DATA_KEY_DIMENSION,
  EMBEDDED_KEYS_STALE_MS,
  resolveEmbeddedMemberKeys,
} from "./dataset-embedded-keys";
import { EmbeddedKeysNotReadyError } from "./embedded-keys-errors";
import { getEmbeddedMemberName } from "./embedded-member-name";

const cache = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  tryLock: vi.fn(),
  runRedisOperation: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/cache", () => ({ cache }));
vi.mock("@/lib/constants", () => ({ AUDIT_LOG_ENABLED: false }));
vi.mock("@/lib/organization/service", () => ({
  getOrganization: () => Promise.resolve({ displayTimeZone: null }),
}));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEventWithoutRequest: () => Promise.resolve(),
}));
// Topic labels come from Hub behind the Topic labeling entitlement; these queries name no topic field.
vi.mock("./dataset-topics", () => ({ getDatasetTopics: vi.fn() }));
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

const validate = async (input = query) =>
  validateChartQuery(input, { dataset: await getDatasetChartFields(scope, { query: input }) });

const membersKey = createCacheKey.custom("analytics", scope.datasetId, "embedded-key-members");
const stored = new Map<string, unknown>();

describe("chart validation after importing Embedded Data", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.embeddedFieldLabel.findMany.mockResolvedValue([]);
    stored.clear();
    stored.set(createCacheKey.custom("analytics", scope.datasetId, "embedded-keys"), {
      keys: [],
      refreshedAt: Date.now() - 60_000,
    });
    stored.set(membersKey, { members: {}, scannedAt: Date.now() - 30_000 });
    cache.get.mockImplementation((key: string) => Promise.resolve({ ok: true, data: stored.get(key) }));
    cache.set.mockImplementation((key: string, value: unknown) => {
      stored.set(key, value);
      return Promise.resolve({ ok: true });
    });
    cache.runRedisOperation.mockImplementation(() =>
      Promise.resolve(
        stored.delete(createCacheKey.custom("analytics", scope.datasetId, "embedded-key-members-lock"))
      )
    );
    cache.tryLock.mockImplementation((key: string) => {
      const acquired = !stored.has(key);
      stored.set(key, true);
      return Promise.resolve({ ok: true, data: acquired });
    });
  });

  test("accepts a new dimension and filter even when both key scans predate the import", async () => {
    const request = await cubeWithKeys("tier", "region");

    await expect(validate()).resolves.toEqual({ ok: true, query });
    expect(request).toHaveBeenCalledWith("load", expect.objectContaining({ cache: "no-cache" }));
    expect(request).toHaveBeenCalledTimes(1);
  });

  test.each(["cold", "warm"])(
    "rejects only the absent filter and throttles repeated misses (%s)",
    async (state) => {
      if (state === "cold") stored.delete(membersKey);
      const request = await cubeWithKeys("tier");

      for (let attempt = 0; attempt < 3; attempt++) {
        await expect(validate()).resolves.toEqual({
          ok: false,
          issues: [expect.objectContaining({ name: "query.filters[0].member", code: "invalid_reference" })],
        });
      }
      expect(request).toHaveBeenCalledTimes(1);
    }
  );

  test("a successful refresh does not block a second import", async () => {
    const first = await cubeWithKeys("tier", "region");
    await expect(validate()).resolves.toEqual({ ok: true, query });
    first.mockRestore();

    await cubeWithKeys("tier", "region", "plan");
    const second = { ...query, dimensions: [getEmbeddedMemberName("plan")] };
    await expect(validate(second)).resolves.toEqual({ ok: true, query: second });
  });

  test.each(["validation", "initial lookup"])(
    "rechecks a new dimension when joining an earlier %s",
    async (source) => {
      if (source === "initial lookup") stored.delete(membersKey);
      const scanned = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      cache.set.mockImplementationOnce(async (key: string, value: unknown) => {
        scanned.resolve();
        await release.promise;
        stored.set(key, value);
        return { ok: true };
      });

      const original = await cubeWithKeys("tier", "region");
      const first = source === "validation" ? validate() : resolveEmbeddedMemberKeys(scope, query.dimensions);
      await scanned.promise;
      original.mockRestore();

      const fresh = await cubeWithKeys("tier", "region", "plan");
      const imported = { ...query, dimensions: [getEmbeddedMemberName("plan")] };
      cache.get.mockClear();
      const second = validate(imported);
      await vi.waitFor(() => expect(cache.get).toHaveBeenCalledWith(membersKey));
      release.resolve();

      await first;
      await expect(second).resolves.toEqual({ ok: true, query: imported });
      expect(fresh).toHaveBeenCalledTimes(1);
    }
  );

  test("remembers a failed first scan instead of immediately retrying it during validation", async () => {
    stored.delete(membersKey);
    const request = await cubeWithKeys("tier", "region");
    request.mockImplementationOnce(() => {
      throw new Error("Cube unavailable");
    });

    await expect(validate()).rejects.toBeInstanceOf(EmbeddedKeysNotReadyError);
    await expect(validate()).rejects.toBeInstanceOf(EmbeddedKeysNotReadyError);
    expect(request).toHaveBeenCalledTimes(1);
  });

  test("uses the keys another instance discovered while acquiring the lock", async () => {
    const request = await cubeWithKeys();
    cache.tryLock.mockImplementationOnce(() => {
      stored.set(membersKey, {
        members: { [getEmbeddedMemberName("tier")]: "tier", [getEmbeddedMemberName("region")]: "region" },
        scannedAt: Date.now(),
      });
      return Promise.resolve({ ok: true, data: true });
    });

    await expect(validate()).resolves.toEqual({ ok: true, query });
    expect(request).not.toHaveBeenCalled();
  });

  test("a failed refresh never confirms a missing field", async () => {
    const request = await cubeWithKeys("tier", "region");
    request.mockImplementationOnce(() => {
      throw new Error("Cube unavailable");
    });
    await expect(validate()).rejects.toMatchObject({ name: "CubeQueryError" });
    await expect(validate()).resolves.toEqual({ ok: true, query });
  });

  test("a completed background scan releases the lock for the next import", async () => {
    stored.set(membersKey, { members: {}, scannedAt: Date.now() - EMBEDDED_KEYS_STALE_MS - 1 });
    const first = await cubeWithKeys("plan");
    await resolveEmbeddedMemberKeys(scope, [getEmbeddedMemberName("plan")]);
    await vi.waitFor(() => expect(cache.set).toHaveBeenCalledTimes(1));
    first.mockRestore();

    await cubeWithKeys("plan", "tier", "region");
    await expect(validate()).resolves.toEqual({ ok: true, query });
  });
});
