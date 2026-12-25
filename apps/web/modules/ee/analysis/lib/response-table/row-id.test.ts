import { expect, test } from "vitest";
import { toRowId } from "./row-id";

test("a row id says nothing about the response, stays the same for it, and differs between datasets", () => {
  const id = toRowId("dataset-1", "order-1001");
  expect(id).toMatch(/^[\w-]{22}$/);
  expect(id).toBe(toRowId("dataset-1", "order-1001"));
  expect(id).not.toBe(toRowId("dataset-1", "order-1002"));
  expect(id).not.toBe(toRowId("dataset-2", "order-1001"));
});
