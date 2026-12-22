/**
 * @vitest-environment jsdom
 */
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, test, vi } from "vitest";
import * as XLSX from "xlsx";
import { toEarlierExcelExport } from "@/modules/survey/excel-export/__fixtures__/earlier-export";
import { editExcelExport } from "@/modules/survey/excel-export/__fixtures__/edit-sheet";
import { createIcuTranslate } from "@/modules/survey/excel-export/__fixtures__/translate";
import { EXCEL_EXPORT_META_SHEET } from "@/modules/survey/excel-export/format";
import { writeExcelExport } from "@/modules/survey/excel-export/write";
import { openZipArchive } from "@/modules/survey/import/core/zip";
import { EVERY_TEXT_SURVEY } from "@/modules/survey/lib/__fixtures__/every-text-survey";
import { writeTranslationsWorkbook } from "@/modules/survey/translations-excel/write";
import { getExcelExportArchiveKind, getExcelExportFileKind } from "./excel-export-file";

const t = createIcuTranslate("en-US");
const exported = () => writeExcelExport({ survey: EVERY_TEXT_SURVEY, t, locale: "en-US" });
const isExport = (bytes: Uint8Array) => getExcelExportArchiveKind(openZipArchive(bytes)) === "export";

/** The export with its meta sheet's rows changed by `edit`, written the way another app might save it. */
const editMeta = (
  bytes: Uint8Array,
  edit: (rows: string[][]) => string[][],
  options: XLSX.WritingOptions = { bookSST: true }
): Uint8Array => {
  const book = XLSX.read(bytes, { type: "array" });
  const rows = XLSX.utils.sheet_to_json<string[]>(book.Sheets[EXCEL_EXPORT_META_SHEET], {
    header: 1,
    raw: false,
    defval: "",
  });
  book.Sheets[EXCEL_EXPORT_META_SHEET] = XLSX.utils.aoa_to_sheet(edit(rows));
  return new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx", ...options }) as Buffer);
};

const workbookOf = (sheets: Record<string, string[][]>, options: XLSX.WritingOptions = {}): Uint8Array => {
  const book = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
  }
  return new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx", ...options }) as Buffer);
};

const setCell = (rows: string[][], row: number, column: number, text: string) =>
  rows.map((cells, index) =>
    index === row ? cells.map((cell, at) => (at === column ? text : cell)) : cells
  );

describe("getExcelExportArchiveKind: this version's export", () => {
  test("tells an Excel export, as written and as re-saved with its texts edited", () => {
    expect(isExport(exported())).toBe(true);
    expect(isExport(editExcelExport(exported(), (rows) => rows.slice(0, 3)))).toBe(true);
  });

  test("reads the meta sheet whether its texts are shared strings or inline", () => {
    expect(isExport(editMeta(exported(), (rows) => rows, { bookSST: false }))).toBe(true);
  });

  test("tells apart a workbook without the meta sheet, or with a valid one first", () => {
    expect(isExport(workbookOf({ Sheet1: [["Question", "Type"]] }))).toBe(false);
    const book = XLSX.read(exported(), { type: "array" });
    const metaRows = XLSX.utils.sheet_to_json<string[]>(book.Sheets[EXCEL_EXPORT_META_SHEET], {
      header: 1,
      raw: false,
      defval: "",
    });
    expect(isExport(workbookOf({ Questions: [["key"]], [EXCEL_EXPORT_META_SHEET]: metaRows }))).toBe(true);
    expect(isExport(workbookOf({ [EXCEL_EXPORT_META_SHEET]: metaRows, Questions: [["key"]] }))).toBe(false);
    expect(isExport(workbookOf({ Questions: [["Question"]], [EXCEL_EXPORT_META_SHEET]: metaRows }))).toBe(
      false
    );
  });

  test("tells apart an export whose texts sheet lost its key column", () => {
    expect(isExport(editExcelExport(exported(), (rows) => rows.map(([, ...rest]) => ["", ...rest])))).toBe(
      false
    );
  });

  test("tells apart a meta sheet of another format, with a label missing or moved, or no survey id", () => {
    expect(isExport(editMeta(exported(), (rows) => setCell(rows, 0, 1, "3")))).toBe(false);
    // 6.2's export, format 1, is one (ENG-7065); its layout with labels out of order is not.
    expect(
      isExport(
        editMeta(exported(), () => [
          ["surveyId", "clsurvey0000000000000001"],
          ["updatedAt", "2026-11-01T00:00:00.000Z"],
          ["format", "1"],
        ])
      )
    ).toBe(true);
    expect(
      isExport(
        editMeta(exported(), () => [
          ["updatedAt", "2026-11-01T00:00:00.000Z"],
          ["surveyId", "clsurvey0000000000000001"],
          ["format", "1"],
        ])
      )
    ).toBe(false);
    expect(isExport(editMeta(exported(), (rows) => setCell(rows, 2, 0, "header")))).toBe(false);
    expect(isExport(editMeta(exported(), (rows) => rows.slice(0, 5)))).toBe(false);
    expect(isExport(editMeta(exported(), (rows) => [rows[1], rows[0], ...rows.slice(2)]))).toBe(false);
    expect(isExport(editMeta(exported(), (rows) => setCell(rows, 5, 1, "")))).toBe(false);
    expect(isExport(editMeta(exported(), (rows) => setCell(rows, 5, 1, "../surveys")))).toBe(false);
  });
});

describe("getExcelExportArchiveKind", () => {
  const META_62 = [
    ["surveyId", "clsurvey0000000000000001"],
    ["updatedAt", "2026-11-01T00:00:00.000Z"],
    ["format", "1"],
  ];
  const kindOf = (bytes: Uint8Array) => getExcelExportArchiveKind(openZipArchive(bytes));

  test("tells an export, this version's or one 6.2 wrote, from any other workbook", () => {
    expect(kindOf(exported())).toBe("export");
    expect(kindOf(editMeta(exported(), () => META_62))).toBe("export");
    // 6.2's layout naming no survey id, or a format 6.2 never wrote.
    expect(kindOf(editMeta(exported(), () => [META_62[0].with(1, "../surveys"), ...META_62.slice(1)]))).toBe(
      "other"
    );
    expect(kindOf(editMeta(exported(), () => [...META_62.slice(0, 2), ["format", "2"]]))).toBe("other");
    // A sheet named like the meta sheet but laid out as neither.
    expect(
      kindOf(
        editMeta(exported(), () => [
          ["surveyId", "x"],
          ["updatedAt", ""],
          ["kind", "1"],
        ])
      )
    ).toBe("other");
    expect(kindOf(workbookOf({ Sheet1: [["Question", "Type"]] }))).toBe("other");
  });
});

describe("getExcelExportArchiveKind: the translations workbook", () => {
  const translations = () => writeTranslationsWorkbook({ survey: EVERY_TEXT_SURVEY, t, locale: "en-US" });
  const kindOf = (bytes: Uint8Array) => getExcelExportArchiveKind(openZipArchive(bytes));

  test("tells a translations workbook by its Locator column and default marker", () => {
    expect(kindOf(translations())).toBe("translations");
  });

  test("tells it by the Info sheet even when the Translations sheet was renamed", () => {
    const book = XLSX.read(translations(), { type: "array" });
    const sheet = book.Sheets.Translations;
    if (!sheet) throw new Error("No Translations sheet");
    book.Sheets["Translate me"] = sheet;
    delete book.Sheets.Translations;
    book.SheetNames = book.SheetNames.map((name) => (name === "Translations" ? "Translate me" : name));
    const renamed = new Uint8Array(
      XLSX.write(book, { type: "buffer", bookType: "xlsx", bookSST: true }) as Buffer
    );

    expect(kindOf(renamed)).toBe("translations");
  });

  test("tells it by the named Translations sheet below a cover sheet, with its Info sheet removed", () => {
    const book = XLSX.read(translations(), { type: "array" });
    const translationsSheet = book.Sheets.Translations;
    const infoSheet = book.Sheets.Info;
    if (!translationsSheet || !infoSheet) throw new Error("fixture sheets missing");
    // A cover sheet inserted first, and the optional Info sheet removed: only the sheet's name is left.
    book.SheetNames.unshift("Cover");
    book.Sheets.Cover = XLSX.utils.aoa_to_sheet([["Translations for the launch survey"]]);
    book.SheetNames = book.SheetNames.filter((name) => name !== "Info");
    delete book.Sheets.Info;
    const covered = new Uint8Array(
      XLSX.write(book, { type: "buffer", bookType: "xlsx", bookSST: true }) as Buffer
    );

    expect(kindOf(covered)).toBe("translations");
  });

  test("does not call a survey export or a random Locator sheet a translations file", () => {
    expect(kindOf(exported())).toBe("export");
    expect(kindOf(workbookOf({ Sheet1: [["Locator"], ["Just a note"]] }))).toBe("other");
  });

  /** The workbook's Translations rows, each a row of text. */
  const translationRows = (): string[][] =>
    XLSX.utils.sheet_to_json<string[]>(XLSX.read(translations(), { type: "array" }).Sheets.Translations, {
      header: 1,
      raw: false,
      defval: "",
    });

  /** Every XML text the classifier parses, by length. */
  const parsedLengths = (run: () => void): number[] => {
    const lengths: number[] = [];
    const parse = DOMParser.prototype.parseFromString;
    const spy = vi.spyOn(DOMParser.prototype, "parseFromString").mockImplementation(function (
      this: DOMParser,
      text: string,
      type: DOMParserSupportedType
    ) {
      lengths.push(text.length);
      return parse.call(this, text, type);
    });
    try {
      run();
    } finally {
      spy.mockRestore();
    }
    return lengths;
  };

  test("reads a large workbook's header without parsing its sheet or shared strings whole", () => {
    const [header, ...rows] = translationRows();
    const filler = Array.from({ length: 20_000 }, (_, index) => [`survey > note${index}`, `Text ${index}`]);
    const large = workbookOf({ Translations: [header ?? [], ...rows, ...filler] }, { bookSST: true });

    let kind = "";
    const lengths = parsedLengths(() => {
      kind = kindOf(large);
    });

    expect(kind).toBe("translations");
    expect(Math.max(...lengths)).toBeLessThan(50_000);
  });

  test("reads the whole shared strings table when a cut through it does not parse", () => {
    // A comment holding a string item: counting start tags lands the cut inside it.
    const bytes = workbookOf({ Translations: translationRows() }, { bookSST: true });
    const files = unzipSync(bytes);
    const path = "xl/sharedStrings.xml";
    const xml = strFromU8(files[path] ?? new Uint8Array());
    const commented = xml.replace(/(<sst[^>]*>)/, `$1${"<!-- <si><t>x</t></si> -->".repeat(70)}`);
    files[path] = strToU8(commented);

    expect(kindOf(zipSync(files))).toBe("translations");
  });

  test("finds a header text when comments in the shared strings throw the count off", () => {
    const files = unzipSync(workbookOf({ Translations: translationRows() }, { bookSST: true }));
    const stringsPath = "xl/sharedStrings.xml";
    const sheetPath = "xl/worksheets/sheet1.xml";
    // 100 unused strings first, so the sheet's first lookup jumps to index 100; closed comments ahead of
    // them make every head hold ten items fewer than it counted.
    const padding = "<!-- <si><t>c</t></si> -->".repeat(10) + "<si><t>unused</t></si>".repeat(100);
    files[stringsPath] = strToU8(
      strFromU8(files[stringsPath] ?? new Uint8Array()).replace(/(<sst[^>]*>)/, `$1${padding}`)
    );
    files[sheetPath] = strToU8(
      strFromU8(files[sheetPath] ?? new Uint8Array()).replaceAll(
        /(<c [^>]*t="s"[^>]*><v>)(\d+)(<\/v>)/g,
        (_match, open: string, index: string, close: string) => `${open}${Number(index) + 100}${close}`
      )
    );

    expect(kindOf(zipSync(files))).toBe("translations");
  });

  test("finds header texts stored past the first shared strings it parses", () => {
    const [header] = translationRows();
    const preamble = Array.from({ length: 14 }, (_, row) =>
      Array.from({ length: 10 }, (_column, column) => `Note ${row}-${column}`)
    );

    expect(kindOf(workbookOf({ Translations: [...preamble, header ?? []] }, { bookSST: true }))).toBe(
      "translations"
    );
  });
});

describe("getExcelExportArchiveKind: an export 6.2 wrote, by its header row (ENG-7065)", () => {
  const kindOf = (bytes: Uint8Array) => getExcelExportArchiveKind(openZipArchive(bytes));
  const earlier = (bytes: Uint8Array) =>
    toEarlierExcelExport(bytes, { surveyId: EVERY_TEXT_SURVEY.id, updatedAt: "2026-11-01T00:00:00.000Z" });
  const plain = () =>
    writeExcelExport({
      survey: { ...structuredClone(EVERY_TEXT_SURVEY), languages: [] },
      t,
      locale: "en-US",
    });
  const withHeader = (bytes: Uint8Array, edit: (header: string[]) => string[]) =>
    editExcelExport(bytes, (rows) => rows.map((row, index) => (index === 0 ? edit(row) : row)));

  test("is one whose header still marks the default text's column, whatever a reviewer added past column Z", () => {
    expect(kindOf(earlier(exported()))).toBe("export");
    expect(kindOf(earlier(plain()))).toBe("export");
    const wide = withHeader(exported(), (header) => [
      ...header,
      ...Array.from({ length: 30 }, (_, index) => `Notes ${index}`),
      "Notes (internal) by Anna",
    ]);
    expect(kindOf(earlier(wide))).toBe("export");
    // A copy of the default column, or a second column for a language: still the export, as the server reads it.
    expect(kindOf(earlier(withHeader(exported(), (header) => header.toSpliced(4, 0, header[3]))))).toBe(
      "export"
    );
    expect(kindOf(earlier(withHeader(exported(), (header) => header.toSpliced(4, 0, "Comments (de)"))))).toBe(
      "export"
    );
  });

  test("is any other workbook once the server could not tell the default text's column", () => {
    // The default language's marker removed, or the Text column of a survey without languages renamed.
    expect(kindOf(earlier(withHeader(exported(), (header) => header.with(3, "English (en)"))))).toBe("other");
    expect(kindOf(earlier(withHeader(plain(), (header) => header.with(3, "Texts"))))).toBe("other");
  });
});

describe("getExcelExportFileKind", () => {
  test("reads a picked file, and answers any other workbook for one that is not a workbook", async () => {
    expect(await getExcelExportFileKind(new Blob([exported()]))).toBe("export");
    expect(
      await getExcelExportFileKind(
        new Blob([
          // A copy, on an ArrayBuffer: a Blob takes no view of a shared buffer.
          new Uint8Array(
            editMeta(exported(), () => [
              ["surveyId", "clsurvey0000000000000001"],
              ["updatedAt", "2026-11-01T00:00:00.000Z"],
              ["format", "1"],
            ])
          ),
        ])
      )
    ).toBe("export");
    expect(await getExcelExportFileKind(new Blob(["not a zip"]))).toBe("other");
  });
});
