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
  vi.mocked(deleteFeedbackRecords).mockImplementation((_workspaceId, chunk) =>
    Promise.resolve({ deletedCount: chunk.length, deletedIds: chunk, notDeletedIds: [] })
  );
});

describe("deleteFeedbackRecordsInBatches", () => {
  test("deletes a selection within the cap in one request", async () => {
    const selected = ids(100);

    await expect(deleteFeedbackRecordsInBatches("ws-1", selected)).resolves.toEqual({
      deletedIds: selected,
      failedIds: [],
      error: null,
    });

    expect(deleteFeedbackRecords).toHaveBeenCalledTimes(1);
    expect(deleteFeedbackRecords).toHaveBeenCalledWith("ws-1", selected, undefined);
  });

  test("chunks selections above the cap and keeps request order", async () => {
    const selected = ids(205);

    const result = await deleteFeedbackRecordsInBatches("ws-1", selected);

    expect(vi.mocked(deleteFeedbackRecords).mock.calls.map(([, chunk]) => chunk.length)).toEqual([
      100, 100, 5,
    ]);
    expect(result).toEqual({ deletedIds: selected, failedIds: [], error: null });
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
      error: null,
    });
  });

  test("stops after a failed chunk, keeping earlier deletions and returning the error", async () => {
    const selected = ids(205);
    const failure = new Error("network");
    vi.mocked(deleteFeedbackRecords)
      .mockResolvedValueOnce({
        deletedCount: 100,
        deletedIds: selected.slice(0, 100),
        notDeletedIds: [],
      })
      .mockRejectedValueOnce(failure);

    const result = await deleteFeedbackRecordsInBatches("ws-1", selected);

    expect(result.deletedIds).toEqual(selected.slice(0, 100));
    expect(result.failedIds).toEqual(selected.slice(100));
    expect(result.error).toBe(failure);
    expect(deleteFeedbackRecords).toHaveBeenCalledTimes(2);
  });

  test("normalizes ids before comparing and returns the caller's original ids", async () => {
    const selected = ["0197F5C8-9D3A-7B2E-8F41-2C6AD0E4B915"];
    vi.mocked(deleteFeedbackRecords).mockImplementationOnce((_workspaceId, chunk) =>
      Promise.resolve({
        deletedCount: chunk.length,
        deletedIds: chunk.map((id) => id.toLowerCase()),
        notDeletedIds: [],
      })
    );

    const result = await deleteFeedbackRecordsInBatches("ws-1", selected);

    expect(deleteFeedbackRecords).toHaveBeenCalledWith("ws-1", [selected[0].toLowerCase()], undefined);
    expect(result).toEqual({ deletedIds: selected, failedIds: [], error: null });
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
      error: null,
    });
  });

  test("names each batch's distinct datasets when every id's dataset is known", async () => {
    const selected = ids(105);
    const datasetOf = (id: string) => (id < "rec-050" ? "ds-a" : "ds-b");

    await deleteFeedbackRecordsInBatches("ws-1", selected, datasetOf);

    expect(vi.mocked(deleteFeedbackRecords).mock.calls.map(([, , datasetIds]) => datasetIds)).toEqual([
      ["ds-a", "ds-b"],
      ["ds-b"],
    ]);
  });

  test("leaves a batch's datasets out when any id's dataset is unknown", async () => {
    const selected = ids(3);

    await deleteFeedbackRecordsInBatches("ws-1", selected, (id) => (id === "rec-001" ? undefined : "ds-a"));

    expect(deleteFeedbackRecords).toHaveBeenCalledWith("ws-1", selected, undefined);
  });
});
