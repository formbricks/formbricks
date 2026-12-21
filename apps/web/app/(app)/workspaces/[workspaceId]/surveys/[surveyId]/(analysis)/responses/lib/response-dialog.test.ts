import { describe, expect, test, vi } from "vitest";
import { createI18n } from "@/lingodotdev/create-i18n";
import en from "@/locales/en-US.json";
import { getResponseDialogText } from "./response-dialog";

// Node needs the CommonJS entry to load the ICU formatter outside the Next.js bundler.
vi.mock("i18next-icu", () => import("i18next-icu/cjs"));

describe("getResponseDialogText", () => {
  const { t } = createI18n("en-US", en);

  test("announces the last loaded response against the full filtered count", () => {
    const page = { currentIndex: 24, matchCount: 27, t };
    expect(getResponseDialogText(page)).toEqual({
      title: "Survey response details",
      description: "Response 25 of 27",
    });
  });

  test("omits an unknown or stale total", () => {
    for (const matchCount of [null, 0]) {
      expect(getResponseDialogText({ currentIndex: 0, matchCount, t }).description).toBe("Response 1");
    }
  });

  test("a linked response outside the list has no position and does not shift listed rows", () => {
    const page = { matchCount: 27, hasUnlistedResponse: true, t };
    expect(getResponseDialogText({ ...page, currentIndex: 0 }).description).toBe("Response");
    expect(getResponseDialogText({ ...page, currentIndex: 1 }).description).toBe("Response 1 of 27");
  });
});
