import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { mockListFeedbackRecords, mockGetFeedbackDirectoriesByWorkspaceId, mockCacheGet, mockCacheSet } =
  vi.hoisted(() => ({
    mockListFeedbackRecords:
      vi.fn<() => Promise<ReturnType<typeof recordsResult | typeof errorResult | typeof nullDataResult>>>(),
    mockGetFeedbackDirectoriesByWorkspaceId: vi.fn<() => Promise<{ id: string; name: string }[]>>(),
    mockCacheGet:
      vi.fn<
        (key: string) => Promise<{ ok: true; data: boolean | null } | { ok: false; error: { code: string } }>
      >(),
    mockCacheSet:
      vi.fn<() => Promise<{ ok: true; data: undefined } | { ok: false; error: { code: string } }>>(),
  }));

vi.mock("@/lib/cache", () => ({
  cache: {
    get: mockCacheGet,
    set: mockCacheSet,
  },
}));

vi.mock("@/modules/hub/service", () => ({
  listFeedbackRecords: mockListFeedbackRecords,
}));

vi.mock("@/modules/ee/feedback-directory/lib/feedback-directory", () => ({
  getFeedbackDirectoriesByWorkspaceId: mockGetFeedbackDirectoriesByWorkspaceId,
}));

const mockWorkspaceId = "workspace-abc-123";
const mockDirectoryId1 = "frd-1";
const mockDirectoryId2 = "frd-2";

const recordsResult = (count: number) => ({
  data: { data: Array.from({ length: count }, (_, i) => ({ id: `rec-${i}` })) },
  error: null,
});

const errorResult = () => ({
  data: null,
  error: { status: 500, message: "Hub error", detail: null },
});

const nullDataResult = () => ({
  data: null,
  error: null,
});

const PROBE = { failFast: true };

const cacheMiss = () => ({ ok: true, data: null }) as const;

const resetCache = () => {
  mockCacheGet.mockResolvedValue(cacheMiss());
  mockCacheSet.mockResolvedValue({ ok: true, data: undefined });
};

describe("hasFeedbackRecordsInDirectories", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCache();
  });

  test("returns false for empty directory list without calling the hub", async () => {
    const { hasFeedbackRecordsInDirectories } = await import("./feedback-records");

    const result = await hasFeedbackRecordsInDirectories([]);

    expect(result).toBe(false);
    expect(mockListFeedbackRecords).not.toHaveBeenCalled();
  });

  test("returns true when any directory has at least one record", async () => {
    mockListFeedbackRecords.mockResolvedValueOnce(recordsResult(0)).mockResolvedValueOnce(recordsResult(1));
    const { hasFeedbackRecordsInDirectories } = await import("./feedback-records");

    const result = await hasFeedbackRecordsInDirectories([mockDirectoryId1, mockDirectoryId2]);

    expect(result).toBe(true);
    expect(mockListFeedbackRecords).toHaveBeenCalledTimes(2);
    expect(mockListFeedbackRecords).toHaveBeenCalledWith({ tenant_id: mockDirectoryId1, limit: 1 }, PROBE);
    expect(mockListFeedbackRecords).toHaveBeenCalledWith({ tenant_id: mockDirectoryId2, limit: 1 }, PROBE);
  });

  test("returns false when all directories are empty and no errors occur", async () => {
    mockListFeedbackRecords.mockResolvedValueOnce(recordsResult(0)).mockResolvedValueOnce(recordsResult(0));
    const { hasFeedbackRecordsInDirectories } = await import("./feedback-records");

    const result = await hasFeedbackRecordsInDirectories([mockDirectoryId1, mockDirectoryId2]);

    expect(result).toBe(false);
  });

  test("returns true when all directories error (unknown availability does not lock flows)", async () => {
    mockListFeedbackRecords.mockResolvedValueOnce(errorResult()).mockResolvedValueOnce(errorResult());
    const { hasFeedbackRecordsInDirectories } = await import("./feedback-records");

    const result = await hasFeedbackRecordsInDirectories([mockDirectoryId1, mockDirectoryId2]);

    expect(result).toBe(true);
  });

  test("returns true when one directory errors and the rest are empty", async () => {
    mockListFeedbackRecords.mockResolvedValueOnce(recordsResult(0)).mockResolvedValueOnce(errorResult());
    const { hasFeedbackRecordsInDirectories } = await import("./feedback-records");

    const result = await hasFeedbackRecordsInDirectories([mockDirectoryId1, mockDirectoryId2]);

    expect(result).toBe(true);
  });

  test("returns true when records exist even if another directory errored", async () => {
    mockListFeedbackRecords.mockResolvedValueOnce(errorResult()).mockResolvedValueOnce(recordsResult(2));
    const { hasFeedbackRecordsInDirectories } = await import("./feedback-records");

    const result = await hasFeedbackRecordsInDirectories([mockDirectoryId1, mockDirectoryId2]);

    expect(result).toBe(true);
  });

  test("treats null data with no error as zero records", async () => {
    mockListFeedbackRecords.mockResolvedValueOnce(nullDataResult());
    const { hasFeedbackRecordsInDirectories } = await import("./feedback-records");

    const result = await hasFeedbackRecordsInDirectories([mockDirectoryId1]);

    expect(result).toBe(false);
  });

  test("returns true for a single directory with records", async () => {
    mockListFeedbackRecords.mockResolvedValueOnce(recordsResult(5));
    const { hasFeedbackRecordsInDirectories } = await import("./feedback-records");

    const result = await hasFeedbackRecordsInDirectories([mockDirectoryId1]);

    expect(result).toBe(true);
  });

  test("queries hub with tenant_id and limit 1 for each directory", async () => {
    mockListFeedbackRecords.mockResolvedValue(recordsResult(0));
    const { hasFeedbackRecordsInDirectories } = await import("./feedback-records");

    await hasFeedbackRecordsInDirectories([mockDirectoryId1, mockDirectoryId2]);

    expect(mockListFeedbackRecords).toHaveBeenCalledTimes(2);
    expect(mockListFeedbackRecords).toHaveBeenNthCalledWith(
      1,
      { tenant_id: mockDirectoryId1, limit: 1 },
      PROBE
    );
    expect(mockListFeedbackRecords).toHaveBeenNthCalledWith(
      2,
      { tenant_id: mockDirectoryId2, limit: 1 },
      PROBE
    );
  });
});

// ENG-3794: the Dashboards and Charts list pages run this probe on every render. Once a directory has
// records it practically never loses them, so a positive answer is cached and the Hub is not asked again.
describe("hasFeedbackRecordsInDirectories caching", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCache();
  });

  test("answers from the cache without calling the Hub once a directory is known to have records", async () => {
    mockCacheGet.mockResolvedValue({ ok: true, data: true });
    const { hasFeedbackRecordsInDirectories } = await import("./feedback-records");

    const result = await hasFeedbackRecordsInDirectories([mockDirectoryId1]);

    expect(result).toBe(true);
    expect(mockCacheGet).toHaveBeenCalledWith(`fb:hub:${mockDirectoryId1}:has_feedback_records`);
    expect(mockListFeedbackRecords).not.toHaveBeenCalled();
  });

  test("caches a directory that has records for five minutes", async () => {
    mockListFeedbackRecords.mockResolvedValueOnce(recordsResult(1));
    const { hasFeedbackRecordsInDirectories } = await import("./feedback-records");

    await hasFeedbackRecordsInDirectories([mockDirectoryId1]);

    expect(mockCacheSet).toHaveBeenCalledWith(
      `fb:hub:${mockDirectoryId1}:has_feedback_records`,
      true,
      5 * 60 * 1000
    );
  });

  test("does not cache an empty directory, so its first record shows up on the next render", async () => {
    mockListFeedbackRecords.mockResolvedValueOnce(recordsResult(0));
    const { hasFeedbackRecordsInDirectories } = await import("./feedback-records");

    await hasFeedbackRecordsInDirectories([mockDirectoryId1]);

    expect(mockCacheSet).not.toHaveBeenCalled();
  });

  test("does not cache a failed probe as a positive answer", async () => {
    mockListFeedbackRecords.mockResolvedValueOnce(errorResult());
    const { hasFeedbackRecordsInDirectories } = await import("./feedback-records");

    const result = await hasFeedbackRecordsInDirectories([mockDirectoryId1]);

    expect(result).toBe(true);
    expect(mockCacheSet).not.toHaveBeenCalled();
  });

  test("only probes the directories the cache cannot answer for", async () => {
    mockCacheGet.mockImplementation((key: string) =>
      Promise.resolve(key.includes(mockDirectoryId1) ? { ok: true, data: true } : cacheMiss())
    );
    mockListFeedbackRecords.mockResolvedValue(recordsResult(0));
    const { hasFeedbackRecordsInDirectories } = await import("./feedback-records");

    const result = await hasFeedbackRecordsInDirectories([mockDirectoryId1, mockDirectoryId2]);

    expect(result).toBe(true);
    expect(mockListFeedbackRecords).toHaveBeenCalledTimes(1);
    expect(mockListFeedbackRecords).toHaveBeenCalledWith({ tenant_id: mockDirectoryId2, limit: 1 }, PROBE);
  });

  test("still probes the Hub when the cache is unavailable", async () => {
    mockCacheGet.mockResolvedValue({ ok: false, error: { code: "redis_connection_error" } });
    mockCacheSet.mockResolvedValue({ ok: false, error: { code: "redis_connection_error" } });
    mockListFeedbackRecords.mockResolvedValueOnce(recordsResult(1));
    const { hasFeedbackRecordsInDirectories } = await import("./feedback-records");

    const result = await hasFeedbackRecordsInDirectories([mockDirectoryId1]);

    expect(result).toBe(true);
    expect(mockListFeedbackRecords).toHaveBeenCalledWith({ tenant_id: mockDirectoryId1, limit: 1 }, PROBE);
  });
});

describe("hasWorkspaceFeedbackRecords", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCache();
  });

  test("returns false when the workspace has no directories", async () => {
    mockGetFeedbackDirectoriesByWorkspaceId.mockResolvedValueOnce([]);
    const { hasWorkspaceFeedbackRecords } = await import("./feedback-records");

    const result = await hasWorkspaceFeedbackRecords(mockWorkspaceId);

    expect(result).toBe(false);
    expect(mockGetFeedbackDirectoriesByWorkspaceId).toHaveBeenCalledWith(mockWorkspaceId);
    expect(mockListFeedbackRecords).not.toHaveBeenCalled();
  });

  test("returns true when at least one workspace directory has records", async () => {
    mockGetFeedbackDirectoriesByWorkspaceId.mockResolvedValueOnce([
      { id: mockDirectoryId1, name: "Dir 1" },
      { id: mockDirectoryId2, name: "Dir 2" },
    ]);
    mockListFeedbackRecords.mockResolvedValueOnce(recordsResult(0)).mockResolvedValueOnce(recordsResult(3));
    const { hasWorkspaceFeedbackRecords } = await import("./feedback-records");

    const result = await hasWorkspaceFeedbackRecords(mockWorkspaceId);

    expect(result).toBe(true);
  });

  test("returns false when all workspace directories are empty", async () => {
    mockGetFeedbackDirectoriesByWorkspaceId.mockResolvedValueOnce([{ id: mockDirectoryId1, name: "Dir 1" }]);
    mockListFeedbackRecords.mockResolvedValueOnce(recordsResult(0));
    const { hasWorkspaceFeedbackRecords } = await import("./feedback-records");

    const result = await hasWorkspaceFeedbackRecords(mockWorkspaceId);

    expect(result).toBe(false);
  });

  test("propagates the hub-error fallback (returns true) for known directories", async () => {
    mockGetFeedbackDirectoriesByWorkspaceId.mockResolvedValueOnce([{ id: mockDirectoryId1, name: "Dir 1" }]);
    mockListFeedbackRecords.mockResolvedValueOnce(errorResult());
    const { hasWorkspaceFeedbackRecords } = await import("./feedback-records");

    const result = await hasWorkspaceFeedbackRecords(mockWorkspaceId);

    expect(result).toBe(true);
  });
});
