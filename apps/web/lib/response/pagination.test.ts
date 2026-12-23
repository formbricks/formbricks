import { describe, expect, test, vi } from "vitest";
import { ExportCancelledError } from "../utils/export-cancelled";
import { responseBatches } from "./pagination";

const row = (n: number) => ({ id: `r${n}`, createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 100 - n)) });
const rows = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => row(from + i));

const drain = async <T>(batches: AsyncIterable<T[]>) => {
  const all: T[][] = [];
  for await (const batch of batches) all.push(batch);
  return all;
};

describe("responseBatches", () => {
  test("pages from the last response of each batch and ends on a short one", async () => {
    const data = rows(0, 25);
    const fetchBatch = vi.fn((cursor) => {
      const start = cursor ? data.findIndex((r) => r.id === cursor.id) + 1 : 0;
      return Promise.resolve(data.slice(start, start + 10));
    });

    const batches = await drain(responseBatches(fetchBatch, 10));

    expect(batches.map((batch) => batch.length)).toEqual([10, 10, 5]);
    expect(fetchBatch).toHaveBeenCalledTimes(3);
    expect(fetchBatch.mock.calls[0][0]).toBeUndefined();
    expect(fetchBatch.mock.calls[1][0]).toEqual({ id: "r9", createdAt: row(9).createdAt });
  });

  test("a read that ends on a full batch asks once more, and an empty batch is not yielded", async () => {
    const fetchBatch = vi.fn((cursor) => Promise.resolve(cursor ? [] : rows(0, 10)));

    const batches = await drain(responseBatches(fetchBatch, 10));

    expect(batches).toHaveLength(1);
    expect(fetchBatch).toHaveBeenCalledTimes(2);
  });

  test("nothing to read yields nothing", async () => {
    expect(await drain(responseBatches(() => Promise.resolve([]), 10))).toEqual([]);
  });

  test("reads lazily: the next query waits for the consumer", async () => {
    const fetchBatch = vi.fn((cursor) => Promise.resolve(cursor ? rows(10, 15) : rows(0, 10)));
    const iterator = responseBatches(fetchBatch, 10);

    await iterator.next();
    expect(fetchBatch).toHaveBeenCalledTimes(1);
    await iterator.next();
    expect(fetchBatch).toHaveBeenCalledTimes(2);
  });

  test("an aborted request stops before the first query and before each next one", async () => {
    const controller = new AbortController();
    const fetchBatch = vi.fn(() => Promise.resolve(rows(0, 10)));
    const iterator = responseBatches(fetchBatch, 10, controller.signal);

    await iterator.next();
    controller.abort();

    await expect(iterator.next()).rejects.toBeInstanceOf(ExportCancelledError);
    expect(fetchBatch).toHaveBeenCalledTimes(1);

    const aborted = new AbortController();
    aborted.abort();
    await expect(responseBatches(fetchBatch, 10, aborted.signal).next()).rejects.toBeInstanceOf(
      ExportCancelledError
    );
    expect(fetchBatch).toHaveBeenCalledTimes(1);
  });

  test("an error of a query ends the read with that error", async () => {
    await expect(responseBatches(() => Promise.reject(new Error("boom")), 10).next()).rejects.toThrow("boom");
  });
});
