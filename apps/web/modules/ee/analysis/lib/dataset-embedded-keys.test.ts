import { flush, mockCache, mockExecute, rows, scope } from "./__mocks__/dataset-embedded-keys-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import {
  EMBEDDED_DATA_KEY_DIMENSION,
  EMBEDDED_KEYS_MATERIAL_SHIFT,
  EMBEDDED_KEYS_STALE_MS,
  FAILED_SCAN_RETRY_MS,
  getDatasetEmbeddedKeys,
  stabilizeTopEmbeddedKeys,
} from "./dataset-embedded-keys";
import { MAX_EMBEDDED_KEYS } from "./embedded-data-fields";

describe("getDatasetEmbeddedKeys", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T12:00:00Z"));
    mockCache.set.mockResolvedValue({ ok: true, data: undefined });
    mockCache.tryLock.mockResolvedValue({ ok: true, data: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("discovers the keys of a dataset seen for the first time, on the plain model, and caches them", async () => {
    mockCache.get.mockResolvedValue({ ok: true, data: null });
    mockExecute.mockResolvedValue(rows("plan", "   ", "x".repeat(129), "Plan", null));

    await expect(getDatasetEmbeddedKeys(scope)).resolves.toEqual(["plan", "Plan"]);
    expect(mockExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({ dimensions: [EMBEDDED_DATA_KEY_DIMENSION], limit: 200 }),
        feedbackDirectoryId: "frd-1",
        source: "charts.embeddedKeyDiscovery",
        embeddedKeys: [],
      })
    );
    expect(mockCache.set).toHaveBeenCalledWith(
      "fb:analytics:frd-1:embedded-keys",
      { keys: ["plan", "Plan"], refreshedAt: Date.now() },
      7 * 24 * 60 * 60 * 1000
    );
  });

  test("has no keys for an empty dataset", async () => {
    mockCache.get.mockResolvedValue({ ok: true, data: null });
    mockExecute.mockResolvedValue([]);

    await expect(getDatasetEmbeddedKeys(scope)).resolves.toEqual([]);
  });

  test("answers a fresh cached list without scanning", async () => {
    mockCache.get.mockResolvedValue({ ok: true, data: { keys: ["plan"], refreshedAt: Date.now() - 1000 } });

    await expect(getDatasetEmbeddedKeys(scope)).resolves.toEqual(["plan"]);
    await flush();
    expect(mockExecute).not.toHaveBeenCalled();
  });

  test("answers a stale list at once and refreshes it in the background, so a new key appears next time", async () => {
    mockCache.get.mockResolvedValue({
      ok: true,
      data: { keys: ["plan"], refreshedAt: Date.now() - EMBEDDED_KEYS_STALE_MS - 1 },
    });
    mockExecute.mockResolvedValue(rows("plan", "brand_new"));

    await expect(getDatasetEmbeddedKeys(scope)).resolves.toEqual(["plan"]);
    await flush();
    await flush();

    expect(mockCache.tryLock).toHaveBeenCalledWith("fb:analytics:frd-1:embedded-keys-lock", "1", 120_000);
    expect(mockCache.set).toHaveBeenCalledWith(
      "fb:analytics:frd-1:embedded-keys",
      { keys: ["plan", "brand_new"], refreshedAt: Date.now() },
      expect.any(Number)
    );
  });

  test("leaves the refresh to whoever holds the lock", async () => {
    mockCache.get.mockResolvedValue({
      ok: true,
      data: { keys: ["plan"], refreshedAt: Date.now() - EMBEDDED_KEYS_STALE_MS - 1 },
    });
    mockCache.tryLock.mockResolvedValue({ ok: true, data: false });

    await getDatasetEmbeddedKeys(scope);
    await flush();
    expect(mockExecute).not.toHaveBeenCalled();
  });

  test("scans once for concurrent first requests", async () => {
    mockCache.get.mockResolvedValue({ ok: true, data: null });
    mockExecute.mockResolvedValue(rows("plan"));

    const results = await Promise.all([getDatasetEmbeddedKeys(scope), getDatasetEmbeddedKeys(scope)]);
    expect(results).toEqual([["plan"], ["plan"]]);
    expect(mockExecute).toHaveBeenCalledTimes(1);
  });

  test("offers no keys rather than failing when discovery or the cache fails", async () => {
    mockCache.get.mockResolvedValue({ ok: true, data: null });
    mockExecute.mockRejectedValue(new Error("cube down"));
    await expect(getDatasetEmbeddedKeys(scope)).resolves.toEqual([]);

    mockCache.get.mockResolvedValue({ ok: false, error: { code: "redis_connection_error" } });
    await expect(getDatasetEmbeddedKeys(scope)).resolves.toEqual([]);
    expect(mockExecute).toHaveBeenCalledTimes(1);
  });

  test("remembers a failed discovery briefly, so the next requests do not rescan", async () => {
    mockCache.get.mockResolvedValue({ ok: true, data: null });
    mockExecute.mockRejectedValue(new Error("cube down"));

    await getDatasetEmbeddedKeys(scope);
    expect(mockCache.set).toHaveBeenCalledWith(
      "fb:analytics:frd-1:embedded-keys",
      { keys: [], refreshedAt: Date.now(), failed: true },
      FAILED_SCAN_RETRY_MS
    );
  });

  test("logs a failed discovery by error name and frames, never Cube's message", async () => {
    mockCache.get.mockResolvedValue({ ok: true, data: null });
    mockExecute.mockRejectedValue(new Error("relation feedback_records: secret column detail"));

    await getDatasetEmbeddedKeys(scope);

    const [fields] = vi.mocked(logger.warn).mock.calls[0] as [Record<string, unknown>];
    expect(fields).toMatchObject({ datasetId: "frd-1", errName: "Error" });
    expect(fields).not.toHaveProperty("err");
    expect(JSON.stringify(fields)).not.toContain("secret column detail");
  });
});

describe("stabilizeTopEmbeddedKeys", () => {
  const full = Array.from({ length: MAX_EMBEDDED_KEYS }, (_, index) => `key_${index}`);
  const newcomers = (count: number) => Array.from({ length: count }, (_, index) => `new_${index}`);
  // The newcomers outrank the last keys of the old set, which fall out of a fresh top 100.
  const rankedWith = (count: number) => [...newcomers(count), ...full];

  test("takes the fresh keys when there is no previous set", () => {
    expect(stabilizeTopEmbeddedKeys(undefined, ["a", "b"])).toEqual(["a", "b"]);
    expect(stabilizeTopEmbeddedKeys([], ["a", "b"])).toEqual(["a", "b"]);
    expect(stabilizeTopEmbeddedKeys([], [])).toEqual([]);
  });

  test("keeps a full set while fewer than the material shift of keys would enter it", () => {
    const shift = EMBEDDED_KEYS_MATERIAL_SHIFT - 1;
    expect(stabilizeTopEmbeddedKeys(full, rankedWith(shift))).toEqual(full);
  });

  test("takes the fresh set once the material shift of keys would enter it", () => {
    const ranked = rankedWith(EMBEDDED_KEYS_MATERIAL_SHIFT);
    expect(stabilizeTopEmbeddedKeys(full, ranked)).toEqual(ranked.slice(0, MAX_EMBEDDED_KEYS));
  });

  test("adds a new key to a set with room, without dropping or reordering the old ones", () => {
    expect(stabilizeTopEmbeddedKeys(["plan", "tier"], ["brand_new", "tier", "plan"])).toEqual([
      "plan",
      "tier",
      "brand_new",
    ]);
  });

  test("never keeps a key that can no longer compile", () => {
    expect(stabilizeTopEmbeddedKeys(["plan", "   "], ["plan"])).toEqual(["plan"]);
  });
});

describe("a stale key set refreshed with small rank shifts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T12:00:00Z"));
    mockCache.set.mockResolvedValue({ ok: true, data: undefined });
    mockCache.tryLock.mockResolvedValue({ ok: true, data: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("stores the same set again, so every compiled model stays valid", async () => {
    const full = Array.from({ length: MAX_EMBEDDED_KEYS }, (_, index) => `key_${index}`);
    mockCache.get.mockResolvedValue({
      ok: true,
      data: { keys: full, refreshedAt: Date.now() - EMBEDDED_KEYS_STALE_MS - 1 },
    });
    mockExecute.mockResolvedValue(rows("climber", ...full));

    await getDatasetEmbeddedKeys(scope);
    await flush();
    await flush();

    expect(mockCache.set).toHaveBeenCalledWith(
      "fb:analytics:frd-1:embedded-keys",
      { keys: full, refreshedAt: Date.now() },
      expect.any(Number)
    );
  });
});
