import { expect, test } from "vitest";
import { createCellBudget } from "./cell-budget";

const sheet = (rows: number, columns: number, text = "") => ({
  rows: Array.from({ length: rows }, () => Array.from({ length: columns }, () => text || null)),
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

test("a long text counts as several cells", () => {
  expect(createCellBudget(1).take(sheet(1, 1, "x".repeat(199)))).toBe(true);
  expect(createCellBudget(1).take(sheet(1, 1, "x".repeat(200)))).toBe(false);
  expect(createCellBudget(2).take(sheet(1, 1, "x".repeat(200)))).toBe(true);
});
