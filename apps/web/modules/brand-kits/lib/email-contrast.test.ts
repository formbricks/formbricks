import { beforeEach, describe, expect, test, vi } from "vitest";
import * as colors from "@formbricks/types/colors";
import type { TBrandKitEmail, TBrandKitEmailInheritedColors } from "../email-style";
import { getEmailContrastWarnings } from "./email-contrast";

vi.mock("@formbricks/types/colors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@formbricks/types/colors")>();
  return { ...actual, getContrastRatio: vi.fn(actual.getContrastRatio) };
});

const UNSET: TBrandKitEmail = {
  logo: null,
  brand: null,
  brandText: null,
  cardBackground: null,
  cardText: null,
  canvasBackground: null,
  canvasText: null,
  footer: null,
  font: null,
  styleSurveyEmails: null,
};

/** What a kit following a plain survey style resolves to: everything readable. */
const INHERITED: TBrandKitEmailInheritedColors = {
  brand: "#1e40af",
  brandText: "#ffffff",
  cardBackground: "#ffffff",
  cardText: "#0f172a",
  canvasBackground: "#e2e8f0",
  canvasText: "#0f172a",
};

describe("getEmailContrastWarnings", () => {
  beforeEach(async () => {
    const actual =
      await vi.importActual<typeof import("@formbricks/types/colors")>("@formbricks/types/colors");
    vi.mocked(colors.getContrastRatio).mockImplementation(actual.getContrastRatio);
  });

  test("no warning while every pair reads", () => {
    expect(getEmailContrastWarnings(UNSET, INHERITED)).toEqual([]);
  });

  test("nothing to measure before the first preview gives the inherited colors", () => {
    expect(getEmailContrastWarnings({ ...UNSET, cardText: "#ffffff" }, undefined)).toEqual([]);
  });

  test.each([
    // [field, its surface, the draft, the line's surface]
    ["brandText", "button", { brand: "#1e40af", brandText: "#1e3a8a" }, "button"],
    ["cardText", "card", { cardText: "#f1f5f9" }, "card"],
    ["canvasText", "canvas", { canvasText: "#cbd5e1" }, "background"],
    ["brand", "card (links in the body)", { brand: "#fde68a", brandText: "#000000" }, "card"],
  ] as const)("warns on %s against the %s", (key, _surface, draft, against) => {
    const warnings = getEmailContrastWarnings({ ...UNSET, ...draft }, INHERITED);

    expect(warnings).toEqual([expect.objectContaining({ key, against, minimum: 4.5 })]);
  });

  test("measures against an inherited surface, and says which way the color has to move", () => {
    // White text the owner set, on the inherited white card.
    expect(getEmailContrastWarnings({ ...UNSET, cardText: "#ffffff" }, INHERITED)).toEqual([
      { key: "cardText", against: "card", ratio: 1, minimum: 4.5, direction: "darker" },
    ]);
  });

  test("measures an inherited color against a surface the owner set", () => {
    // The inherited brand blue on a card the owner made navy: links in the body can't be read.
    expect(
      getEmailContrastWarnings({ ...UNSET, cardBackground: "#172554", cardText: "#ffffff" }, INHERITED)
    ).toEqual([expect.objectContaining({ key: "brand", against: "card", direction: "lighter" })]);
  });

  test("rounds the ratio down, so a failing pair never reads as the minimum", () => {
    // #777777 on white is 4.48 : 1.
    expect(getEmailContrastWarnings({ ...UNSET, cardText: "#777777" }, INHERITED)).toEqual([
      expect.objectContaining({ key: "cardText", ratio: 4.4 }),
    ]);
    // #767676 on white is 4.54 : 1.
    expect(getEmailContrastWarnings({ ...UNSET, cardText: "#767676" }, INHERITED)).toEqual([]);
  });

  test("a pair at exactly 4.5 : 1 passes, as the survey tab measures", () => {
    vi.mocked(colors.getContrastRatio).mockReturnValue(4.5);

    expect(getEmailContrastWarnings({ ...UNSET, cardText: "#777777" }, INHERITED)).toEqual([]);
  });
});
