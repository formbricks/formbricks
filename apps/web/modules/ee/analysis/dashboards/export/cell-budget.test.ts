import { expect, test } from "vitest";
import { createCellBudget } from "./cell-budget";

const sheet = (rows: number, columns: number) => ({
  header: Array.from({ length: columns }, () => "Column"),
  rows: Array.from({ length: rows }, () => []),
});

test("sheets fit up to the last cell, and one that does not leaves its room to others", () => {
  const budget = createCellBudget(20);
  expect(budget.take(sheet(5, 3))).toBe(true);
  expect(budget.take(sheet(3, 2))).toBe(false);
  expect(budget.isSpent()).toBe(false);
  expect(budget.take(sheet(5, 1))).toBe(true);
  expect(budget.isSpent()).toBe(true);
  expect(budget.take(sheet(0, 4))).toBe(true);
});
