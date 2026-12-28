import { flush, mockCache, mockExecute, rows, scope } from "./__mocks__/dataset-embedded-keys-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { CubeQueryError } from "@/modules/ee/analysis/api/lib/cube-client";
import {
  EMBEDDED_DATA_KEY_DIMENSION,
  EMBEDDED_KEYS_MATERIAL_SHIFT,
  EMBEDDED_KEYS_STALE_MS,
  FAILED_SCAN_RETRY_MS,
  RARE_EMBEDDED_KEY_CLASSES,
  getEmbeddedKeysForQuery,
  getRareEmbeddedKeyClass,
  groupRareEmbeddedKeys,
  resolveEmbeddedMemberKeys,
} from "./dataset-embedded-keys";
import {
  MAX_EMBEDDED_KEYS,
  MAX_RARE_EMBEDDED_KEYS,
  MAX_RARE_EMBEDDED_KEYS_BYTES,
  MAX_TOKEN_EMBEDDED_KEYS,
} from "./embedded-data-fields";
import { EmbeddedKeysNotReadyError, RareEmbeddedKeysConflictError } from "./embedded-keys-errors";
import { getEmbeddedMemberName } from "./embedded-member-name";

describe("a saved query's keys outside the top keys", () => {
  const KEYS_KEY = "fb:analytics:frd-1:embedded-keys";
  const MEMBERS_KEY = "fb:analytics:frd-1:embedded-key-members";
  const topKeys = Array.from({ length: MAX_EMBEDDED_KEYS }, (_, index) => `top_${index}`);
  const member = getEmbeddedMemberName;
  let stored: Record<string, unknown>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T12:00:00Z"));
    stored = { [KEYS_KEY]: { keys: topKeys, refreshedAt: Date.now() } };
    mockCache.get.mockImplementation((key: string) =>
      Promise.resolve({ ok: true, data: stored[key] ?? null })
    );
    mockCache.set.mockImplementation((key: string, value: unknown) => {
      stored[key] = value;
      return Promise.resolve({ ok: true, data: undefined });
    });
    mockCache.tryLock.mockResolvedValue({ ok: true, data: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("resolves nothing and scans nothing for no members, or members among the top keys", async () => {
    await expect(resolveEmbeddedMemberKeys(scope, [])).resolves.toEqual(new Map());
    await expect(resolveEmbeddedMemberKeys(scope, [member("top_0"), member("top_99")])).resolves.toEqual(
      new Map([
        [member("top_0"), "top_0"],
        [member("top_99"), "top_99"],
      ])
    );
    expect(mockExecute).not.toHaveBeenCalled();
  });

  test("finds a key that fell out of the top 100 with one scan, and caches what it found", async () => {
    mockExecute.mockResolvedValue(rows(...topKeys, "rare plan", "   "));

    await expect(resolveEmbeddedMemberKeys(scope, [member("rare plan"), member("top_1")])).resolves.toEqual(
      new Map([
        [member("top_1"), "top_1"],
        [member("rare plan"), "rare plan"],
      ])
    );
    expect(mockExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({ dimensions: [EMBEDDED_DATA_KEY_DIMENSION], limit: 2000 }),
        embeddedKeys: [],
      })
    );
    expect(mockCache.set).toHaveBeenCalledWith(
      MEMBERS_KEY,
      expect.objectContaining({ scannedAt: Date.now() }),
      expect.any(Number)
    );

    // Asked again, the cached scan answers.
    mockExecute.mockClear();
    await expect(resolveEmbeddedMemberKeys(scope, [member("rare plan")])).resolves.toEqual(
      new Map([[member("rare plan"), "rare plan"]])
    );
    expect(mockExecute).not.toHaveBeenCalled();
  });

  test("leaves out a member no key compiles to, without rescanning within the stale period", async () => {
    mockExecute.mockResolvedValue(rows("other"));
    const gone = "FeedbackRecords.ed_gone_00000000";

    await expect(resolveEmbeddedMemberKeys(scope, [gone])).resolves.toEqual(new Map());
    await expect(resolveEmbeddedMemberKeys(scope, [gone])).resolves.toEqual(new Map());
    expect(mockExecute).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + EMBEDDED_KEYS_STALE_MS + 1);
    stored[KEYS_KEY] = { keys: topKeys, refreshedAt: Date.now() };
    await resolveEmbeddedMemberKeys(scope, [gone]);
    await flush();
    await flush();
    expect(mockExecute).toHaveBeenCalledTimes(2);
  });

  test("answers from a stale scan at once and rescans in the background under the lock", async () => {
    stored[MEMBERS_KEY] = {
      members: { [member("rare plan")]: "rare plan" },
      scannedAt: Date.now() - EMBEDDED_KEYS_STALE_MS - 1,
    };
    let finishScan: (value: unknown) => void = () => undefined;
    mockExecute.mockReturnValue(new Promise((resolve) => (finishScan = resolve)));

    // The request does not wait on the rescan: it answers what the stale scan knows.
    await expect(
      resolveEmbeddedMemberKeys(scope, [member("rare plan"), member("brand new")])
    ).resolves.toEqual(new Map([[member("rare plan"), "rare plan"]]));
    await flush();
    expect(mockCache.tryLock).toHaveBeenCalledWith(
      "fb:analytics:frd-1:embedded-key-members-lock",
      expect.any(String),
      expect.any(Number)
    );
    expect(mockExecute).toHaveBeenCalledTimes(1);

    finishScan(rows("rare plan", "brand new"));
    await flush();
    await flush();
    await expect(resolveEmbeddedMemberKeys(scope, [member("brand new")])).resolves.toEqual(
      new Map([[member("brand new"), "brand new"]])
    );
  });

  test("leaves the background rescan to whoever holds the lock", async () => {
    stored[MEMBERS_KEY] = { members: {}, scannedAt: Date.now() - EMBEDDED_KEYS_STALE_MS - 1 };
    mockCache.tryLock.mockResolvedValue({ ok: true, data: false });

    await resolveEmbeddedMemberKeys(scope, [member("rare plan")]);
    await flush();
    expect(mockExecute).not.toHaveBeenCalled();
  });

  test("scans once for concurrent first resolutions in this process", async () => {
    mockExecute.mockResolvedValue(rows("rare plan"));

    await Promise.all([
      resolveEmbeddedMemberKeys(scope, [member("rare plan")]),
      resolveEmbeddedMemberKeys(scope, [member("rare plan")]),
    ]);
    expect(mockExecute).toHaveBeenCalledTimes(1);
  });

  test("resolves only the top keys when the cache is down, and never scans", async () => {
    mockCache.get.mockResolvedValue({ ok: false, error: { code: "redis_connection_error" } });

    await expect(resolveEmbeddedMemberKeys(scope, [member("rare plan")])).resolves.toEqual(new Map());
    expect(mockExecute).not.toHaveBeenCalled();
  });

  test("a failed scan resolves nothing past the top keys, and is remembered briefly", async () => {
    mockExecute.mockRejectedValue(new CubeQueryError(false));

    await expect(resolveEmbeddedMemberKeys(scope, [member("rare plan"), member("top_2")])).resolves.toEqual(
      new Map([[member("top_2"), "top_2"]])
    );
    expect(mockCache.set).toHaveBeenCalledWith(
      MEMBERS_KEY,
      { members: {}, scannedAt: Date.now(), failed: true },
      FAILED_SCAN_RETRY_MS
    );
    await resolveEmbeddedMemberKeys(scope, [member("rare plan")]);
    expect(mockExecute).toHaveBeenCalledTimes(1);
    const [fields] = vi.mocked(logger.warn).mock.calls[0] as [Record<string, unknown>];
    expect(fields).toMatchObject({ errName: "CubeQueryError" });
    expect(fields).not.toHaveProperty("err");
  });

  test("a token carries the top keys, in one canonical order, for a query naming none outside them", async () => {
    const sorted = [...topKeys].sort();
    await expect(getEmbeddedKeysForQuery(scope, { measures: ["FeedbackRecords.count"] })).resolves.toEqual(
      sorted
    );
    await expect(getEmbeddedKeysForQuery(scope, { dimensions: [member("top_5")] })).resolves.toEqual(sorted);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  describe("rare keys a saved query names", () => {
    const rare = Array.from({ length: 35 }, (_, index) => `rare_${index}`);
    const buckets = groupRareEmbeddedKeys(rare);
    const keysFor = (...keys: string[]) =>
      getEmbeddedKeysForQuery(scope, { measures: ["FeedbackRecords.count"], dimensions: keys.map(member) });

    beforeEach(() => {
      mockExecute.mockResolvedValue(rows(...topKeys, ...rare));
    });

    const bytesOf = (keys: readonly string[]) =>
      keys.reduce((sum, key) => sum + Buffer.byteLength(JSON.stringify(key), "utf8"), 0);
    const bucketOf = (key: string) => buckets.find((bucket) => bucket.includes(key)) ?? [];

    test("group into fixed buckets: deterministic, bounded, every key in exactly one", () => {
      expect(groupRareEmbeddedKeys([])).toEqual([]);
      expect(groupRareEmbeddedKeys([...rare].reverse())).toEqual(buckets);
      expect(buckets.flat().sort()).toEqual([...rare].sort());
      for (const bucket of buckets) {
        expect(bucket.length).toBeLessThanOrEqual(MAX_RARE_EMBEDDED_KEYS);
        expect(bytesOf(bucket)).toBeLessThanOrEqual(MAX_RARE_EMBEDDED_KEYS_BYTES);
        // A bucket never mixes classes.
        expect(new Set(bucket.map(getRareEmbeddedKeyClass)).size).toBe(1);
      }
    });

    test("put each key in one of a fixed number of classes by its hash", () => {
      const classes = new Set(rare.map(getRareEmbeddedKeyClass));
      expect(classes.size).toBeLessThanOrEqual(RARE_EMBEDDED_KEY_CLASSES);
      for (const key of rare) {
        expect(getRareEmbeddedKeyClass(key)).toBe(
          Number.parseInt(member(key).slice(-8), 16) % RARE_EMBEDDED_KEY_CLASSES
        );
      }
      // 35 keys over 8 classes fit one bucket per class.
      expect(buckets.length).toBeLessThanOrEqual(RARE_EMBEDDED_KEY_CLASSES);
    });

    test("a new rare key changes only the buckets of its own class", () => {
      const added = "rare_new";
      const after = groupRareEmbeddedKeys([...rare, added]);
      const addedClass = getRareEmbeddedKeyClass(added);
      const untouched = (all: string[][]) =>
        all.filter((bucket) => getRareEmbeddedKeyClass(bucket[0]) !== addedClass);
      expect(untouched(after)).toEqual(untouched(buckets));
    });

    test("cap each bucket by UTF-8 bytes too, for long and CJK keys", () => {
      const long = Array.from({ length: 30 }, (_, index) => `${index}`.padEnd(128, "x"));
      const cjk = Array.from({ length: 30 }, (_, index) => `${index}${"区".repeat(100)}`);
      for (const bucket of [...groupRareEmbeddedKeys(long), ...groupRareEmbeddedKeys(cjk)]) {
        expect(bytesOf(bucket)).toBeLessThanOrEqual(MAX_RARE_EMBEDDED_KEYS_BYTES);
      }
    });

    test("add the named key's whole bucket and keep every top key, so the model is one per bucket", async () => {
      const [first, second] = buckets[0];
      const tokenA = await keysFor(first);
      const tokenB = await keysFor(second);
      const tokenAB = await keysFor(second, first, "top_7");

      expect(tokenA).toEqual([...topKeys, ...buckets[0]].sort());
      expect(tokenB).toEqual(tokenA);
      expect(tokenAB).toEqual(tokenA);
      expect(tokenA.length).toBeLessThanOrEqual(MAX_TOKEN_EMBEDDED_KEYS);
    });

    test("keys of another bucket compile another model", async () => {
      expect(await keysFor(buckets[1][0])).toEqual([...topKeys, ...buckets[1]].sort());
    });

    test("refuse a query naming rare keys of several buckets, so picks cannot mint new key sets", async () => {
      await expect(keysFor(buckets[0][0], buckets[1][0])).rejects.toBeInstanceOf(
        RareEmbeddedKeysConflictError
      );
      await expect(keysFor(buckets[0][0], buckets[1][0], buckets[2][0])).rejects.toBeInstanceOf(
        RareEmbeddedKeysConflictError
      );
      // Two keys of one bucket, with top keys alongside, still share the bucket's model.
      expect(await keysFor(bucketOf(buckets[0][0])[0], buckets[0][1] ?? buckets[0][0], "top_3")).toEqual(
        [...topKeys, ...buckets[0]].sort()
      );
    });

    test("bound the models a dataset can compile by its buckets, whatever the picks", async () => {
      const tokens = new Set<string>();
      for (const key of rare) tokens.add(JSON.stringify(await keysFor(key)));
      expect(tokens.size).toBe(buckets.length);
    });
  });

  describe("keys new since the top keys were scanned", () => {
    // Two keys of different classes: as rare keys they would fall in different buckets.
    const candidates = ["destination", "touchpoint", "visa_type", "segment", "channel", "region"];
    const groupBy = candidates[0];
    const filterOn =
      candidates.find((key) => getRareEmbeddedKeyClass(key) !== getRareEmbeddedKeyClass(groupBy)) ?? "";
    const query = {
      measures: ["FeedbackRecords.count"],
      dimensions: [member(groupBy)],
      filters: [{ member: member(filterOn), operator: "equals", values: ["x"] }],
    };

    test("a chart grouped by one and filtered on another refreshes the catalog and runs", async () => {
      expect(filterOn).not.toBe("");
      // The catalog was scanned while the dataset had no keys, and is not stale yet.
      stored[KEYS_KEY] = { keys: [], refreshedAt: Date.now() - 60_000 };
      mockExecute.mockResolvedValue(rows(groupBy, filterOn));

      await expect(getEmbeddedKeysForQuery(scope, query)).resolves.toEqual([groupBy, filterOn].sort());
      expect(stored[KEYS_KEY]).toEqual({ keys: [groupBy, filterOn], refreshedAt: Date.now() });
    });

    test("after a failed scan, refreshes the catalog rather than calling the new keys rare", async () => {
      stored[KEYS_KEY] = { keys: [], refreshedAt: Date.now(), failed: true };
      mockExecute.mockResolvedValue(rows(groupBy, filterOn));

      await expect(getEmbeddedKeysForQuery(scope, query)).resolves.toEqual([groupBy, filterOn].sort());
    });

    test("says the fields are not available yet when the refresh fails, never that they conflict", async () => {
      stored[KEYS_KEY] = { keys: [], refreshedAt: Date.now() - 60_000 };
      mockExecute
        .mockResolvedValueOnce(rows(groupBy, filterOn))
        .mockRejectedValueOnce(new Error("cube down"));

      await expect(getEmbeddedKeysForQuery(scope, query)).rejects.toBeInstanceOf(EmbeddedKeysNotReadyError);
    });

    test("keeps a named key the refresh pushes out of the top keys", async () => {
      const full = Array.from({ length: MAX_EMBEDDED_KEYS }, (_, index) => `top_${index}`);
      stored[KEYS_KEY] = { keys: full, refreshedAt: Date.now() - 60_000 };
      // The newcomers reach the material shift, so the fresh ranking replaces the set and drops the last top key.
      const newcomers = Array.from({ length: EMBEDDED_KEYS_MATERIAL_SHIFT }, (_, index) => `new_${index}`);
      const pushedOut = full[MAX_EMBEDDED_KEYS - 1];
      mockExecute.mockResolvedValue(rows(groupBy, filterOn, ...newcomers, ...full));
      const naming = { ...query, dimensions: [member(groupBy), member(pushedOut)] };

      const keys = await getEmbeddedKeysForQuery(scope, naming);

      expect(keys).toEqual(expect.arrayContaining([groupBy, filterOn, pushedOut]));
    });

    test("keeps a pushed-out key the member scan does not reach, from the old top keys", async () => {
      const full = Array.from({ length: MAX_EMBEDDED_KEYS }, (_, index) => `top_${index}`);
      stored[KEYS_KEY] = { keys: full, refreshedAt: Date.now() - 60_000 };
      const newcomers = Array.from({ length: EMBEDDED_KEYS_MATERIAL_SHIFT }, (_, index) => `new_${index}`);
      const pushedOut = full[MAX_EMBEDDED_KEYS - 1];
      // The member scan stops before the pushed-out key (its row limit); the discovery scan drops it from the top keys.
      mockExecute
        .mockResolvedValueOnce(rows(groupBy, filterOn, ...newcomers, ...full.slice(0, -1)))
        .mockResolvedValueOnce(rows(groupBy, filterOn, ...newcomers, ...full));
      const naming = { ...query, dimensions: [member(groupBy), member(pushedOut)] };

      const keys = await getEmbeddedKeysForQuery(scope, naming);

      expect(keys).toEqual(expect.arrayContaining([groupBy, filterOn, pushedOut]));
    });

    test("still refuses keys that stay rare once the catalog is fresh, without widening the token", async () => {
      const full = Array.from({ length: MAX_EMBEDDED_KEYS }, (_, index) => `top_${index}`);
      stored[KEYS_KEY] = { keys: full, refreshedAt: Date.now() - 60_000 };
      // Two newcomers are fewer than the material shift: the full top set is kept and they stay rare.
      mockExecute.mockResolvedValue(rows(...full, groupBy, filterOn));

      await expect(getEmbeddedKeysForQuery(scope, query)).rejects.toBeInstanceOf(
        RareEmbeddedKeysConflictError
      );
      expect(mockExecute).toHaveBeenCalledTimes(2);

      // The catalog is now as fresh as the scan, so the next refusal costs no rescan.
      mockExecute.mockClear();
      await expect(getEmbeddedKeysForQuery(scope, query)).rejects.toBeInstanceOf(
        RareEmbeddedKeysConflictError
      );
      expect(mockExecute).not.toHaveBeenCalled();
    });
  });
});
