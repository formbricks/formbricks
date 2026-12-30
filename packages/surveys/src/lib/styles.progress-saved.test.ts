// @vitest-environment happy-dom
import { getBaseWorkspaceStyling } from "./__mocks__/styles-setup";
import { describe, expect, test } from "vitest";
import { AA_CONTRAST_RATIO, getContrastRatio } from "./color";
import { addCustomThemeToDom, getDarkThemeCss } from "./styles";

/** "Progress saved" is small print whose Restart must stay readable, whatever colors a brand kit combines. */
const CARDS = [
  "#ffffff",
  "#e2e8f0",
  "#94a3b8",
  "#808080",
  "#b91c1c",
  "#1e40af",
  "#0f172a",
  "#000000",
  "#fde047",
];
const HEADLINES = [undefined, "#0f172a", "#ffffff", "#808080", "#94a3b8", "#fde047"];

const readColor = (css: string) => /--fb-progress-saved-text-color: (#[\da-f]{6});/i.exec(css)?.[1] ?? "";

describe("the color of the Progress saved line", () => {
  test.each(CARDS)("clears WCAG AA on a %s card, light and dark", (card) => {
    for (const headline of HEADLINES) {
      const styling = getBaseWorkspaceStyling({
        cardBackgroundColor: { light: card, dark: card },
        ...(headline && { elementHeadlineColor: { light: headline, dark: headline } }),
      });
      addCustomThemeToDom({ styling });
      const lightCss = (document.getElementById("formbricks__css__custom")?.textContent ?? "").split(
        '[data-appearance="dark"]'
      )[0];

      for (const css of [lightCss, getDarkThemeCss(styling)]) {
        expect(getContrastRatio(readColor(css), card)).toBeGreaterThanOrEqual(AA_CONTRAST_RATIO);
      }
    }
  });

  test("keeps the branding's color where that is readable", () => {
    const css = getDarkThemeCss(
      getBaseWorkspaceStyling({
        cardBackgroundColor: { light: "#ffffff", dark: "#000000" },
        elementHeadlineColor: { light: "#000000", dark: "#ffffff" },
      })
    );
    expect(readColor(css)).toBe(/--fb-signature-text-color: (#[\da-f]{6});/i.exec(css)?.[1]);
  });
});
