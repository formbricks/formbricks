import { describe, expect, test } from "vitest";
import {
  EN,
  SURVEY,
  added,
  elementOf,
  exported,
  importSheet,
  questionByCode,
  t,
} from "./__fixtures__/apply-sheet";
import { editExcelExport, rowOf } from "./__fixtures__/edit-sheet";
import { readExportBytes } from "./__fixtures__/read-export";
import { applyExcelExport } from "./apply";
import { createExcelExportLabels } from "./labels";

describe("applyExcelExport: columns", () => {
  test("uses the column order of a sheet whose ID and Type headers were moved", async () => {
    const applied = await importSheet((rows) =>
      [...rows, added("moved", "Free text", "Moved?")].map(([key, id, type, en, de, logic]) => [
        key,
        type,
        id,
        en,
        de,
        logic,
      ])
    );

    expect(questionByCode(applied.survey, "moved")?.type).toBe("openText");
  });
});

describe("applyExcelExport: columns that would write the same texts", () => {
  test("lets a column a header change left out take no texts from one that writes them", async () => {
    const sheet = readExportBytes(
      editExcelExport(exported(), (rows) => {
        rows[rowOf(rows, "element.open.placeholder")][EN] = "Write here";
        return rows;
      })
    );
    // The default language's column not found, and another that writes the default text.
    const read = {
      ...sheet,
      languages: [{ code: "en", column: null }, { code: "default", column: EN }, ...sheet.languages.slice(1)],
      rows: sheet.rows.map((row) => ({
        ...row,
        cells: new Map([...row.cells, ["default", row.cells.get("en") ?? ""]]),
      })),
    };
    const applied = await applyExcelExport(SURVEY, {
      read,
      labels: createExcelExportLabels([t]),
      newElement: () => {
        throw new Error("no rows are added");
      },
      t,
      truncatedSuffix: t("workspace.surveys.export.excel.truncated"),
    });

    expect((elementOf(applied.survey, "open").placeholder as Record<string, string>).default).toBe(
      "Write here"
    );
    expect(applied.issues).toEqual(
      expect.arrayContaining([
        {
          code: "sheet_language_skipped",
          severity: "warning",
          params: { code: "en", cause: "column_missing" },
        },
      ])
    );
    expect(applied.issues).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ params: expect.objectContaining({ cause: "duplicate" }) }),
      ])
    );
  });
});

describe("applyExcelExport: codes the meta sheet names", () => {
  test("cuts a code from the meta sheet before the report echoes it", async () => {
    const sheet = readExportBytes(exported());
    const long = "x".repeat(200);
    const applied = await applyExcelExport(SURVEY, {
      read: { ...sheet, languages: [...sheet.languages, { code: long, column: null }] },
      labels: createExcelExportLabels([t]),
      newElement: () => {
        throw new Error("no rows are added");
      },
      t,
      truncatedSuffix: t("workspace.surveys.export.excel.truncated"),
    });

    const missing = applied.issues.find(({ params }) => params?.cause === "column_missing");
    expect(missing?.params?.code).toBe(`${"x".repeat(99)}…`);
  });
});
