import { beforeEach, describe, expect, test, vi } from "vitest";
import { deleteFeedbackRecords } from "./api-client";
import { deleteFeedbackRecordsInBatches } from "./bulk-delete";

vi.mock("./api-client", () => ({
  deleteFeedbackRecords: vi.fn(),
}));

const ids = (count: number, prefix = "rec") =>
  Array.from({ length: count }, (_, index) => `${prefix}-${String(index).padStart(3, "0")}`);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(deleteFeedbackRecords).mockImplementation(async (_workspaceId, chunk) => ({
    deletedCount: chunk.length,
    deletedIds: chunk,
    notDeletedIds: [],
  }));
});

describe("deleteFeedbackRecordsInBatches", () => {
  test("deletes a selection within the cap in one request", async () => {
    const selected = ids(100);

    await expect(deleteFeedbackRecordsInBatches("ws-1", selected)).resolves.toEqual({
      deletedIds: selected,
      failedIds: [],
    });

    expect(deleteFeedbackRecords).toHaveBeenCalledTimes(1);
    expect(deleteFeedbackRecords).toHaveBeenCalledWith("ws-1", selected);
  });

  test("chunks selections above the cap and keeps request order", async () => {
    const selected = ids(205);

    const result = await deleteFeedbackRecordsInBatches("ws-1", selected);

    expect(vi.mocked(deleteFeedbackRecords).mock.calls.map(([, chunk]) => chunk.length)).toEqual([
      100, 100, 5,
    ]);
    expect(result.deletedIds).toEqual(selected);
    expect(result.failedIds).toEqual([]);
  });

  test("drops only ids the server confirmed as deleted", async () => {
    vi.mocked(deleteFeedbackRecords).mockResolvedValueOnce({
      deletedCount: 1,
      deletedIds: ["rec-002"],
      notDeletedIds: ["rec-000", "rec-001"],
    });

    await expect(deleteFeedbackRecordsInBatches("ws-1", ids(3))).resolves.toEqual({
      deletedIds: ["rec-002"],
      failedIds: ["rec-000", "rec-001"],
    });
  });

  test("keeps a failed chunk's ids and still deletes later chunks", async () => {
    const selected = ids(105);
    vi.mocked(deleteFeedbackRecords)
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({
        deletedCount: 5,
        deletedIds: selected.slice(100),
        notDeletedIds: [],
      });

    const result = await deleteFeedbackRecordsInBatches("ws-1", selected);

    expect(result.deletedIds).toEqual(selected.slice(100));
    expect(result.failedIds).toEqual(selected.slice(0, 100));
    expect(deleteFeedbackRecords).toHaveBeenCalledTimes(2);
  });

  test("ignores deleted ids the caller did not select", async () => {
    vi.mocked(deleteFeedbackRecords).mockResolvedValueOnce({
      deletedCount: 1,
      deletedIds: ["not-selected"],
      notDeletedIds: ["rec-000"],
    });

    await expect(deleteFeedbackRecordsInBatches("ws-1", ["rec-000"])).resolves.toEqual({
      deletedIds: [],
      failedIds: ["rec-000"],
    });
  });
});
