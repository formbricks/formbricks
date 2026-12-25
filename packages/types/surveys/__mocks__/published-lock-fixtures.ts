import { getPublishedLockViolations } from "../published-lock";

export type TestElement = Record<string, unknown> & { id: string; type: string };

export const block = (id: string, ...elements: TestElement[]) => ({ id, name: id, elements });

export const option = (id: string, label: Record<string, string>, code?: string) => ({
  id,
  label,
  ...(code === undefined ? {} : { code }),
});

export const apple = option("a", { default: "Apple", de: "Apfel" }, "1");
export const banana = option("b", { default: "Banana", de: "Banane" }, "2");
export const row1 = option("r1", { default: "Row" }, "1");
export const row2 = option("r2", { default: "Row 2" }, "2");
export const col1 = option("c1", { default: "Col" }, "1");
export const col2 = option("c2", { default: "Col 2" }, "2");

export const single = (overrides: Record<string, unknown> = {}): TestElement => ({
  id: "q1",
  type: "multipleChoiceSingle",
  headline: { default: "Pick one" },
  required: true,
  code: "q1",
  choices: [apple, banana],
  ...overrides,
});

export const matrix = (overrides: Record<string, unknown> = {}): TestElement => ({
  id: "m1",
  type: "matrix",
  headline: { default: "Rate" },
  required: true,
  code: "m1",
  rows: [row1, row2],
  columns: [col1, col2],
  ...overrides,
});

export const survey = (status: string, ...elements: TestElement[]) => ({
  status,
  blocks: [block("b1", ...elements)],
});

export const kinds = (stored: ReturnType<typeof survey>, next: ReturnType<typeof survey>) =>
  getPublishedLockViolations(stored, next).map((violation) => violation.kind);
