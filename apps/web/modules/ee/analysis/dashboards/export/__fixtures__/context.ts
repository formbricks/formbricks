import { createIcuTranslate } from "@/modules/survey/excel-export/__fixtures__/translate";
import type { TExportContext } from "../types";

/** The context a download is written with, in the app's own English and a zone far from UTC. */
export const buildExportContext = (labels: Record<string, string> = {}): TExportContext => ({
  t: createIcuTranslate("en-US"),
  locale: "en-US",
  timeZone: "America/New_York",
  now: new Date("2026-12-26T02:00:00.000Z"),
  fieldLabel: (field) => labels[field] ?? field,
});
