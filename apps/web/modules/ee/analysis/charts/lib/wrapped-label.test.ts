import { describe, expect, test } from "vitest";
import { fitWrappedLabel } from "./wrapped-label";

describe("fitWrappedLabel", () => {
  // 6.5px a character: a 65px slot holds ten.
  const SLOT = 65;
  const countLines = (text: string, cap = 10) => {
    let lines = 1;
    let used = 0;
    for (const word of text.split(" ")) {
      if (used > 0 && used + 1 + word.length > cap) {
        lines += 1;
        used = word.length;
      } else used += used > 0 ? 1 + word.length : word.length;
    }
    return lines;
  };

  test("leaves a label that fits alone", () => {
    expect(fitWrappedLabel("Billing › Invoices", 200, 3)).toBe("Billing › Invoices");
    expect(fitWrappedLabel("Gender", SLOT, 3)).toBe("Gender");
  });

  test("ellipsizes a single word wider than the slot instead of clipping it", () => {
    expect(fitWrappedLabel("Unclassified", SLOT, 3)).toBe("Unclassif…");
    expect(fitWrappedLabel("Performance", SLOT, 3)).toBe("Performan…");
  });

  test("shortens the topic and keeps the subtopic whole when a path overflows its lines", () => {
    const cut = fitWrappedLabel("Integrations and third-party apps › Webhooks", SLOT, 3);

    expect(cut.endsWith(" › Webhooks")).toBe(true);
    expect(cut).toContain("…");
    expect(countLines(cut)).toBeLessThanOrEqual(3);
  });

  test("ends a cut with one mark, never two dots", () => {
    const cut = fitWrappedLabel("Mobile app › Crashes and freezes on launch", SLOT, 3);

    expect(cut).not.toMatch(/\.\.|……/);
    expect(countLines(cut)).toBeLessThanOrEqual(3);
  });

  test("does not double the mark when the cut lands inside an over-wide word", () => {
    for (const label of [
      "Integrations and third-party integrations › Webhooks",
      "Sign-in › Two-factor authentication",
      "Extraordinarily long single word that cannot ever fit here",
    ]) {
      expect(fitWrappedLabel(label, SLOT, 3)).not.toContain("……");
    }
  });

  test("wraps a Chinese, Japanese or Korean label between characters instead of cutting it to one line", () => {
    // Twelve wide characters, two Latin letters each: five to a 65px line.
    const label = "顧客サポートの返信が遅い";
    expect(fitWrappedLabel(label, SLOT, 3)).toBe(label);
    expect(fitWrappedLabel(label, SLOT, 2)).toBe(`${label.slice(0, 9)}…`);
    expect(fitWrappedLabel("請求 › 返金の遅れ", SLOT, 3)).toBe("請求 › 返金の遅れ");
  });

  test("cuts an ordinary label that overflows from its end", () => {
    const cut = fitWrappedLabel("one two three four five six seven eight nine ten", SLOT, 2);

    expect(cut.endsWith("…")).toBe(true);
    expect(countLines(cut)).toBeLessThanOrEqual(2);
  });

  test("returns the label untouched without a usable box", () => {
    expect(fitWrappedLabel("Unclassified", 0, 3)).toBe("Unclassified");
  });
});
