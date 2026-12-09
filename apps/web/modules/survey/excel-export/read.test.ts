import { describe, expect, test } from "vitest";
import * as XLSX from "xlsx";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { SurveyImportInputError } from "@/modules/survey/import/core/errors";
import { SURVEY_IMPORT_SHEET_MAX_CELL_CHARS } from "@/modules/survey/import/limits";
import { EVERY_TEXT_SURVEY } from "@/modules/survey/lib/__fixtures__/every-text-survey";
import { toEarlierExcelExport } from "./__fixtures__/earlier-export";
import { editExcelExport } from "./__fixtures__/edit-sheet";
import { readExportBytes } from "./__fixtures__/read-export";
import { createIcuTranslate } from "./__fixtures__/translate";
import { EXCEL_EXPORT_META_SHEET, readEarlierLanguageHeader } from "./format";
import { EXCEL_EXPORT_IMPORT_MAX_TEXT_CHARS } from "./limits";
import { ExcelExportNotRecognizedError } from "./read";
import { writeExcelExport } from "./write";

const t = createIcuTranslate("en-US");
const exported = () => writeExcelExport({ survey: EVERY_TEXT_SURVEY, t, locale: "en-US" });
const read = readExportBytes;

/** The workbook with its meta sheet's rows changed by `edit`. */
const editMeta = (bytes: Uint8Array, edit: (rows: string[][]) => string[][] | null): Uint8Array => {
  const book = XLSX.read(bytes, { type: "array" });
  const rows = XLSX.utils.sheet_to_json<string[]>(book.Sheets[EXCEL_EXPORT_META_SHEET], {
    header: 1,
    raw: false,
    defval: "",
  });
  const next = edit(rows);
  if (next === null) {
    delete book.Sheets[EXCEL_EXPORT_META_SHEET];
    book.SheetNames = book.SheetNames.filter((name) => name !== EXCEL_EXPORT_META_SHEET);
    book.Workbook = { Sheets: [{ Hidden: 0 }] };
  } else {
    book.Sheets[EXCEL_EXPORT_META_SHEET] = XLSX.utils.aoa_to_sheet(next);
  }
  return new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);
};

const refusalOf = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    if (error instanceof ExcelExportNotRecognizedError) return "not_recognized";
    if (error instanceof SurveyImportInputError) return String(error.invalidParams[0]?.code);
    throw error;
  }
  return undefined;
};

describe("excelExportFromBook", () => {
  test("reads every row of an export with its key, Question ID, Type and one cell per language", () => {
    const sheet = read(exported());

    expect(sheet.locales).toEqual(["en-US"]);
    expect(sheet.listsLanguages).toBe(true);
    expect(sheet.surveyId).toBe(EVERY_TEXT_SURVEY.id);
    expect(sheet.updatedAt).toBe("2026-10-30T12:00:00.000Z");
    expect(sheet.languages).toEqual([
      { code: "en", column: 3 },
      { code: "de", column: 4 },
    ]);
    expect(sheet.rows[0]).toEqual({
      row: 2,
      key: "welcomeCard.headline",
      questionId: "",
      type: "Welcome card: Headline",
      cells: new Map([
        ["en", "Welcome"],
        ["de", "Willkommen"],
      ]),
    });
    expect(sheet.rows.find((row) => row.key === "element.open.headline")).toMatchObject({
      questionId: "open",
      type: "Free text",
    });
    expect(sheet.duplicateRows).toEqual([]);
  });

  test("keeps rows added in the sheet, without a key, and leaves out empty ones", () => {
    const sheet = read(
      editExcelExport(exported(), (rows) => [
        ...rows,
        ["", "", "", "", "", ""],
        ["", "new_q", "Free text", "New question?", "", ""],
      ])
    );

    expect(sheet.rows.at(-1)).toEqual({
      row: 3 + sheet.rows.length - 1,
      key: "",
      questionId: "new_q",
      type: "Free text",
      cells: new Map([
        ["en", "New question?"],
        ["de", ""],
      ]),
    });
  });

  test("reads the first of two rows with one key, and names the second", () => {
    const sheet = read(editExcelExport(exported(), (rows) => [...rows, [...rows[1]]]));

    expect(sheet.duplicateRows).toEqual([sheet.rows.length + 2]);
  });

  test("finds columns by their headers, wherever they were moved", () => {
    const sheet = read(
      editExcelExport(exported(), (rows) =>
        rows.map(([key, id, type, en, de, logic]) => [key, de, logic, type, en, id])
      )
    );

    expect(sheet.languages).toEqual([
      { code: "en", column: 4 },
      { code: "de", column: 1 },
    ]);
    expect(sheet.rows.find((row) => row.key === "element.open.headline")).toMatchObject({
      questionId: "open",
      type: "Free text",
    });
  });

  test("refuses a sheet whose cells hold more text than a survey can, counting a repeated string per cell", () => {
    // One long string in thousands of cells costs one shared string in the file, but each cell is copied
    // on its own when the rows leave the worker.
    const long = "x".repeat(SURVEY_IMPORT_SHEET_MAX_CELL_CHARS);
    const rowsNeeded = Math.ceil(EXCEL_EXPORT_IMPORT_MAX_TEXT_CHARS / (2 * long.length)) + 1;
    const bytes = editExcelExport(exported(), (rows) => [
      ...rows,
      ...Array.from({ length: rowsNeeded }, () => ["", "", "Choice 1", long, long, ""]),
    ]);

    expect(bytes.byteLength).toBeLessThan(2 * 1024 * 1024);
    try {
      read(bytes);
      expect.unreachable();
    } catch (error) {
      expect((error as SurveyImportInputError).invalidParams[0]).toMatchObject({
        code: "document_limit_exceeded",
        identifier: "text_size",
      });
    }
  });

  test("tells a workbook that is not an Excel export of a survey apart", () => {
    const plain = new Uint8Array(
      XLSX.write(
        (() => {
          const book = XLSX.utils.book_new();
          XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Question", "Type"]]), "Sheet1");
          return book;
        })(),
        { type: "buffer", bookType: "xlsx" }
      ) as Buffer
    );

    expect(refusalOf(() => read(plain))).toBe("not_recognized");
    expect(refusalOf(() => read(editMeta(exported(), () => null)))).toBe("not_recognized");
    expect(
      refusalOf(() =>
        read(editMeta(exported(), (rows) => rows.map((row, index) => (index === 0 ? ["format", "3"] : row))))
      )
    ).toBe("not_recognized");
    expect(
      refusalOf(() => read(editExcelExport(exported(), (rows) => rows.map(([, ...rest]) => ["", ...rest]))))
    ).toBe("not_recognized");
    // A meta sheet laid out as 6.2's, of a format it never wrote.
    expect(
      refusalOf(() =>
        read(
          editMeta(exported(), () => [
            ["surveyId", "clsurvey0000000000000001"],
            ["updatedAt", "2026-11-01T00:00:00.000Z"],
            ["format", "2"],
          ])
        )
      )
    ).toBe("not_recognized");
    // An export written before the meta sheet named its survey.
    expect(refusalOf(() => read(editMeta(exported(), (rows) => rows.slice(0, 5))))).toBe("not_recognized");
    // An export time that is not one.
    expect(
      refusalOf(() =>
        read(
          editMeta(exported(), (rows) =>
            rows.map((row, index) => (index === 6 ? [row[0], "yesterday"] : row))
          )
        )
      )
    ).toBe("not_recognized");
  });
});

describe("excelExportFromBook, on an export 6.2 wrote (format 1, ENG-7065)", () => {
  const EXPORTED_AT = "2026-11-01T00:00:00.000Z";
  const earlier = (bytes: Uint8Array = exported()) =>
    toEarlierExcelExport(bytes, { surveyId: EVERY_TEXT_SURVEY.id, updatedAt: EXPORTED_AT });

  test("reads its rows as this version's: languages by the code their headers end in, ID and Type where 6.2 wrote them", () => {
    const sheet = read(earlier());
    const current = read(exported());

    // 6.2 recorded no locale: its default marker, "— default", is en-US's.
    expect(sheet.locales).toEqual(["en-US"]);
    expect(sheet.listsLanguages).toBe(false);
    expect(sheet.surveyId).toBe(EVERY_TEXT_SURVEY.id);
    expect(sheet.updatedAt).toBe(EXPORTED_AT);
    // The default language's header, "English (en) — default", names its code as the others do.
    expect(sheet.languages).toEqual(current.languages);
    expect(sheet.rows).toEqual(current.rows);
    expect(sheet.duplicateRows).toEqual([]);
  });

  test("reads the headers every locale wrote, including CJK ones without a space", () => {
    for (const locale of ["de-DE", "ja-JP", "zh-Hans-CN"]) {
      const sheet = read(
        earlier(writeExcelExport({ survey: EVERY_TEXT_SURVEY, t: createIcuTranslate(locale), locale }))
      );
      expect(sheet.languages, locale).toEqual([
        { code: "en", column: 3 },
        { code: "de", column: 4 },
      ]);
    }
  });

  test("finds a language column 6.2 wrote wherever it was moved, and reads ID and Type where 6.2 wrote them", () => {
    const sheet = read(
      earlier(
        editExcelExport(exported(), (rows) =>
          rows.map(([key, id, type, en, de, logic]) => [key, id, type, logic, de, en])
        )
      )
    );

    // The default language's column first, wherever it is: the one `getTextKeys` writes into the default.
    expect(sheet.languages).toEqual([
      { code: "en", column: 5 },
      { code: "de", column: 4 },
    ]);
    expect(sheet.rows.find((row) => row.key === "element.open.headline")).toMatchObject({
      questionId: "open",
      type: "Free text",
      cells: new Map([
        ["de", "Was sollen wir verbessern?"],
        ["en", "What should we improve?"],
      ]),
    });
  });

  test("reads the one text column of a survey without languages by its header, whatever a reviewer added", () => {
    const plain = { ...structuredClone(EVERY_TEXT_SURVEY), languages: [] } as TSurvey;
    const bytes = earlier(writeExcelExport({ survey: plain, t, locale: "en-US" }));

    expect(read(bytes).languages).toEqual([{ code: "default", column: 3 }]);
    // A comment column, a translation and a note naming a code: the text column stays first, the default's;
    // the coded ones follow, for the apply to check against the survey's languages, even one with text
    // after its code, as only the default language's header had in a survey with languages. `(default)`
    // names no language, so it never reaches the default text.
    const added = editExcelExport(bytes, (rows) =>
      rows.map((row, index) => [
        ...row,
        index === 0 ? "Comments" : "",
        index === 0 ? "Deutsch (de)" : "",
        index === 0 ? "Notes (internal) by Anna" : "",
        index === 0 ? "Notes (default)" : "",
      ])
    );
    expect(read(earlier(added)).languages).toEqual([
      { code: "default", column: 3 },
      { code: "de", column: 6 },
      { code: "internal", column: 7 },
    ]);
    // Its Logic column deleted.
    expect(
      read(earlier(editExcelExport(bytes, (rows) => rows.map((row) => row.slice(0, 4))))).languages
    ).toEqual([{ code: "default", column: 3 }]);
  });

  test("never reads `(default)` in a header as a language, so a note cannot write the default text", () => {
    const languages = read(earlier(exported())).languages;
    const noted = editExcelExport(exported(), (rows) =>
      rows.map((row, index) => [...row, index === 0 ? "Notes (default)" : "a note"])
    );
    expect(read(earlier(noted)).languages).toEqual(languages);
  });

  test("is no export it reads when no column can be told for the default text", () => {
    const plain = { ...structuredClone(EVERY_TEXT_SURVEY), languages: [] } as TSurvey;
    const bytes = earlier(writeExcelExport({ survey: plain, t, locale: "en-US" }));

    // The text column renamed, or deleted so that Logic sits where it was.
    expect(
      refusalOf(() =>
        read(
          earlier(
            editExcelExport(bytes, (rows) => rows.map((row, i) => (i === 0 ? row.with(3, "Texts") : row)))
          )
        )
      )
    ).toBe("not_recognized");
    expect(
      refusalOf(() =>
        read(
          earlier(editExcelExport(bytes, (rows) => rows.map((row) => [...row.slice(0, 3), ...row.slice(4)])))
        )
      )
    ).toBe("not_recognized");
    // A survey with languages whose default column lost its marker: never guessed from the others.
    expect(
      refusalOf(() =>
        read(
          earlier(
            editExcelExport(exported(), (rows) =>
              rows.map((row, i) => (i === 0 ? row.with(3, "English (en)") : row))
            )
          )
        )
      )
    ).toBe("not_recognized");
  });

  test("reads a language named twice from the column 6.2 wrote, and reports the other", () => {
    const languages = read(earlier()).languages;
    const twice = earlier(
      editExcelExport(exported(), (rows) =>
        rows.map((row, index) => [...row, index === 0 ? `${row[4]} – geprüft` : "geprüft"])
      )
    );

    expect(read(twice).languages).toEqual(languages);
    expect(read(twice).ignoredColumns).toEqual(["German (de) – geprüft"]);
    expect(read(earlier()).ignoredColumns).toEqual([]);
  });

  test("reads a language from the column 6.2 wrote, past a reviewer's column for it in front", () => {
    const languages = read(earlier()).languages;
    const inFront = earlier(
      editExcelExport(exported(), (rows) =>
        rows.map((row, index) => [
          ...row.slice(0, 4),
          index === 0 ? `${row[4]} – geprüft` : "geprüft",
          ...row.slice(4),
        ])
      )
    );

    const sheet = read(inFront);
    expect(sheet.languages).toEqual(
      languages.map((language) => (language.code === "de" ? { ...language, column: 5 } : language))
    );
    expect(sheet.ignoredColumns).toEqual(["German (de) – geprüft"]);
  });

  test("reads neither of two columns for a language that look alike, and reports both", () => {
    // Excel inserts a column to the left: a reviewer's "Comments (de)" lands in front of "German (de)".
    const commented = earlier(
      editExcelExport(exported(), (rows) =>
        rows.map((row, index) => [
          ...row.slice(0, 4),
          index === 0 ? "Comments (de)" : "Check this",
          ...row.slice(4),
        ])
      )
    );

    const sheet = read(commented);
    expect(sheet.languages).toEqual([{ code: "en", column: 3 }]);
    expect(sheet.ignoredColumns).toEqual(["Comments (de)", "German (de)"]);
    // The same with the comment column on the right: which one is the export's is a guess either way.
    const after = earlier(
      editExcelExport(exported(), (rows) =>
        rows.map((row, index) => [...row, index === 0 ? "Comments (de)" : "Check this"])
      )
    );
    expect(read(after).languages).toEqual([{ code: "en", column: 3 }]);
    expect(read(after).ignoredColumns).toEqual(["German (de)", "Comments (de)"]);
  });

  test("tells no default column from two marked for one language", () => {
    const copied = earlier(
      editExcelExport(exported(), (rows) => rows.map((row) => [...row.slice(0, 4), row[3], ...row.slice(4)]))
    );

    expect(refusalOf(() => read(copied))).toBe("not_recognized");
  });

  test("names the locales its header was written in, to read its Type cells back", () => {
    const germanT = createIcuTranslate("de-DE");
    const german = earlier(writeExcelExport({ survey: EVERY_TEXT_SURVEY, t: germanT, locale: "de-DE" }));
    expect(read(german).locales).toEqual(["de-DE"]);

    const plain = { ...EVERY_TEXT_SURVEY, languages: [] };
    // 6.2 wrote "Text" in four locales and "Texte" in one.
    expect(read(earlier(writeExcelExport({ survey: plain, t: germanT, locale: "de-DE" }))).locales).toEqual([
      "de-DE",
      "en-US",
      "ro-RO",
      "sv-SE",
    ]);
    const frenchT = createIcuTranslate("fr-FR");
    expect(read(earlier(writeExcelExport({ survey: plain, t: frenchT, locale: "fr-FR" }))).locales).toEqual([
      "fr-FR",
    ]);
  });

  test("reports a column whose header names `(default)`, which is no language", () => {
    const noted = earlier(
      editExcelExport(exported(), (rows) =>
        rows.map((row, index) => [...row, index === 0 ? "Reviewed (default)" : "ok"])
      )
    );

    expect(read(noted).languages).toEqual(read(earlier()).languages);
    expect(read(noted).ignoredColumns).toEqual(["Reviewed (default)"]);
  });

  test("reads the default text from the column 6.2 marked, never from a Text column a reviewer put in front", () => {
    const noted = earlier(
      editExcelExport(exported(), (rows) =>
        rows.map((row, index) => [
          ...row.slice(0, 3),
          index === 0 ? "Text" : "Check the wording",
          ...row.slice(3),
        ])
      )
    );

    const sheet = read(noted);
    expect(sheet.languages).toEqual([
      { code: "en", column: 4 },
      { code: "de", column: 5 },
    ]);
    expect(sheet.ignoredColumns).toEqual(["Text"]);
  });

  test("reads the default language from the column 6.2 marked, past a plain copy of it", () => {
    const copied = earlier(
      editExcelExport(exported(), (rows) =>
        rows.map((row, index) => [
          ...row.slice(0, 3),
          index === 0 ? "English (en)" : "a copy",
          ...row.slice(3),
        ])
      )
    );

    expect(read(copied).languages).toEqual([
      { code: "en", column: 4 },
      { code: "de", column: 5 },
    ]);
  });

  test("reads a column a reviewer added to a survey with languages as a language's, whatever follows its code", () => {
    const noted = earlier(
      editExcelExport(exported(), (rows) =>
        rows.map((row, index) => [
          ...row,
          index === 0 ? "Notes (internal) by Anna" : "a note",
          index === 0 ? "Kommentar (intern)" : "ein Kommentar",
        ])
      )
    );

    expect(read(noted).languages).toEqual([
      { code: "en", column: 3 },
      { code: "de", column: 4 },
      { code: "internal", column: 6 },
      { code: "intern", column: 7 },
    ]);
  });

  test("never takes a reviewer's column for the default text when 6.2's marker for it is gone", () => {
    const plain = { ...structuredClone(EVERY_TEXT_SURVEY), languages: [] } as TSurvey;
    const renamed = earlier(
      editExcelExport(writeExcelExport({ survey: plain, t, locale: "en-US" }), (rows) =>
        rows.map((row, index) =>
          index === 0 ? [...row.with(3, "Texts"), "Notes (internal) — draft"] : [...row, "a note"]
        )
      )
    );

    expect(refusalOf(() => read(renamed))).toBe("not_recognized");
  });

  // Pinned to the strings 6.2 wrote (origin/release/6.2's locales), not to today's writer.
  test.each([
    [["key", "Frage-ID", "Typ", "Englisch (en) — Standard", "Deutsch (de)", "Logik"]],
    [["key", "質問ID", "タイプ", "英語(en)— デフォルト", "ドイツ語(de)", "ロジック"]],
    [["key", "Fråge-ID", "Typ", "Engelska (en) – standard", "Tyska (de)", "Logik"]],
    [["key", "Question ID", "Type", "English (en) — default", "German (de)", "Logic"]],
  ])("reads 6.2's own header row %j", (header) => {
    const sheet = read(earlier(editExcelExport(exported(), (rows) => [header, ...rows.slice(1)])));

    expect(sheet.languages).toEqual([
      { code: "en", column: 3 },
      { code: "de", column: 4 },
    ]);
  });
});

describe("readEarlierLanguageHeader", () => {
  test.each([
    ["English (en) — default", { code: "en", isDefault: true, isBare: false, locale: "en-US" }],
    ["English (en)   —   default ", { code: "en", isDefault: true, isBare: false, locale: "en-US" }],
    ["Svenska (sv) – standard", { code: "sv", isDefault: true, isBare: false, locale: "sv-SE" }],
    ["Englisch (en) — Standard", { code: "en", isDefault: true, isBare: false, locale: "de-DE" }],
    ["Deutsch (de) – geprüft", { code: "de", isDefault: false, isBare: false, locale: null }],
    ["Notes (internal) by Anna", { code: "internal", isDefault: false, isBare: false, locale: null }],
    ["Deutsch (de)", { code: "de", isDefault: false, isBare: true, locale: null }],
    ["English (United Kingdom) (en-GB)", { code: "en-GB", isDefault: false, isBare: true, locale: null }],
    ["英語(en)— デフォルト", { code: "en", isDefault: true, isBare: false, locale: "ja-JP" }],
    ["英語（en）", { code: "en", isDefault: false, isBare: true, locale: null }],
    ["Text", null],
    ["Logic", null],
    ["()", null],
  ])("%s", (header, expected) => {
    expect(readEarlierLanguageHeader(header)).toEqual(expected);
  });
});
