import { describe, expect, test } from "vitest";
import { shouldReopenSettingsCard } from "./use-settings-card";

describe("shouldReopenSettingsCard", () => {
  test("opens when a problem appears on the card", () => {
    expect(
      shouldReopenSettingsCard(
        { hasProblem: false, validationPass: 1 },
        { hasProblem: true, validationPass: 2 }
      )
    ).toBe(true);
  });

  test("opens again when a new refused attempt finds the problem still there", () => {
    expect(
      shouldReopenSettingsCard(
        { hasProblem: true, validationPass: 1 },
        { hasProblem: true, validationPass: 2 }
      )
    ).toBe(true);
  });

  test("stays as the author left it while the same attempt's problem stands", () => {
    expect(
      shouldReopenSettingsCard(
        { hasProblem: true, validationPass: 1 },
        { hasProblem: true, validationPass: 1 }
      )
    ).toBe(false);
  });

  test("does not open for an attempt that finds no problem on the card", () => {
    expect(
      shouldReopenSettingsCard(
        { hasProblem: true, validationPass: 1 },
        { hasProblem: false, validationPass: 2 }
      )
    ).toBe(false);
    expect(
      shouldReopenSettingsCard(
        { hasProblem: false, validationPass: 1 },
        { hasProblem: false, validationPass: 2 }
      )
    ).toBe(false);
  });
});
