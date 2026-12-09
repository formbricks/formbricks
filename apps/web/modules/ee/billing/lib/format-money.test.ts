import { describe, expect, test } from "vitest";
import { formatCents } from "./format-money";

describe("formatCents", () => {
  test("drops the cents of a whole amount", () => {
    expect(formatCents(4900, "usd", "en-US")).toBe("$49");
  });

  test("keeps the cents of an amount that has them", () => {
    expect(formatCents(1250, "eur", "en-US")).toBe("€12.50");
  });

  test("formats in the given locale", () => {
    expect(formatCents(1250, "eur", "de-DE")).toBe("12,50 €");
  });
});
