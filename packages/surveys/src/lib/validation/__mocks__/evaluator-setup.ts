import type { TFunction } from "i18next";
import { vi } from "vitest";

// Mock translation function
const mockT = vi.fn((key: string) => {
  return key;
}) as unknown as TFunction;

// Mock only getTranslations; keep the real getLocalizedValue so these tests exercise the actual
// localization fallback the evaluator relies on (a hand-rolled mirror masked ENG-2001).
vi.mock("@/lib/i18n", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/i18n")>();
  const mockTFn = vi.fn((key: string) => key) as unknown as TFunction;
  return {
    ...actual,
    getTranslations: () => mockTFn,
  };
});

// Mock i18n.config to return our mock translation function
vi.mock("@/lib/i18n.config", () => ({
  default: {
    language: "en",
    changeLanguage: vi.fn(),
    getFixedT: vi.fn(() => mockT),
  },
}));
