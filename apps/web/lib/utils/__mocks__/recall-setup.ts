import { vi } from "vitest";

// Mock dependencies
vi.mock("@/lib/i18n/utils", () => ({
  getLocalizedValue: (obj: Record<string, string> | undefined, lang: string) => {
    if (typeof obj === "string") return obj;
    if (!obj) return "";
    return obj[lang] || obj["default"] || "";
  },
}));

vi.mock("@/lib/pollyfills/structuredClone", () => ({
  structuredClone: vi.fn(<T>(obj: T): T => JSON.parse(JSON.stringify(obj)) as T),
}));

vi.mock("@/lib/utils/date-display", () => ({
  formatStoredDateForDisplay: vi.fn((value: string, format: string | undefined, locale: string) => {
    if (value === "2023-01-01") {
      return `formatted-${locale}-${format ?? "iso"}`;
    }

    if (value === "01-02-2023" && format === "M-d-y") {
      return `legacy-${locale}-${format}`;
    }

    return null;
  }),
}));

/**
 * One Embedded Data definition as the readers see it: joined from the tables and inlined onto the
 * survey at load. ENG-2628 made this the only thing `recall.ts` resolves a token against, in the
 * editor as well as everywhere else, so the fixtures below declare fields as rows rather than as the
 * legacy `variables` / `hiddenFields` columns.
 */
export const embeddedField = (
  storageKey: string,
  name: string,
  source: "computed" | "ingested",
  dataType: "string" | "number" = "string"
) => ({
  field: { name, source, dataType, defaultValue: null, locked: false, key: null },
  link: { storageKey },
});
