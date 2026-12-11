import { describe, expect, test } from "vitest";
import { toExportLocales } from "./export-locales";

describe("toExportLocales", () => {
  test("reads in the one locale the sheet names", () => {
    expect(toExportLocales(["de-DE"], "en-US")).toEqual(["de-DE"]);
  });

  test("puts the importer's locale first when the sheet names it among others", () => {
    expect(toExportLocales(["de-DE", "en-US", "ro-RO", "sv-SE"], "sv-SE")).toEqual([
      "sv-SE",
      "de-DE",
      "en-US",
      "ro-RO",
    ]);
  });

  test("drops what is not one of ours, and falls back to the importer's when nothing is", () => {
    expect(toExportLocales(["xx-XX", "fr-FR"], "en-US")).toEqual(["fr-FR"]);
    expect(toExportLocales(["xx-XX"], "pt-BR")).toEqual(["pt-BR"]);
    expect(toExportLocales([], "ja-JP")).toEqual(["ja-JP"]);
  });
});
