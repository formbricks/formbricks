import { describe, expect, test } from "vitest";
import * as XLSX from "xlsx";
import { EVERY_TEXT_SURVEY } from "@/modules/survey/lib/__fixtures__/every-text-survey";
import { createIcuTranslate } from "../excel-export/__fixtures__/translate";
import { writeExcelExport } from "../excel-export/write";
import { TRANSLATIONS_INFO_SHEET, TRANSLATIONS_SHEET } from "./format";
import { readTranslationsBook, translationsFromBook } from "./read";
import { type TTranslationsFileReason, TranslationsFileError } from "./types";
import { writeTranslationsWorkbook } from "./write";

const t = createIcuTranslate("en-US");
const SURVEY = EVERY_TEXT_SURVEY;

const exportBytes = (survey = SURVEY) => writeTranslationsWorkbook({ survey, t, locale: "en-US" });
const readBack = (bytes: Uint8Array) => XLSX.read(bytes, { type: "array", dense: true });

const rowsOf = (bytes: Uint8Array, sheetName = TRANSLATIONS_SHEET): string[][] => {
  const book = XLSX.read(bytes, { type: "array" });
  const sheet = book.Sheets[sheetName];
  if (!sheet) throw new Error(`No sheet ${sheetName}`);
  return XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, raw: false, defval: "" }).map((row) => {
    const trimmed = [...row];
    while (trimmed.at(-1) === "") trimmed.pop();
    return trimmed;
  });
};

const editSheet = (
  bytes: Uint8Array,
  sheetName: string,
  edit: (rows: string[][]) => string[][]
): Uint8Array => {
  const book = XLSX.read(bytes, { type: "array" });
  const sheet = book.Sheets[sheetName];
  if (!sheet) throw new Error(`No sheet ${sheetName}`);
  const rows = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, raw: false, defval: "" });
  book.Sheets[sheetName] = XLSX.utils.aoa_to_sheet(edit(rows.map((row) => [...row])));
  return new Uint8Array(
    XLSX.write(book, { type: "array", bookType: "xlsx", bookSST: true, compression: true }) as ArrayBuffer
  );
};

const refusalOf = (bytes: Uint8Array): TTranslationsFileReason | undefined => {
  try {
    translationsFromBook(readBack(bytes));
  } catch (error) {
    if (error instanceof TranslationsFileError) return error.reason;
    throw error;
  }
  return undefined;
};

describe("writeTranslationsWorkbook", () => {
  test("writes Locator, the default language first, then every other survey language", () => {
    const bytes = exportBytes();
    const [header] = rowsOf(bytes);

    expect(header).toEqual(["Locator", "English (en) — default", "German (de)"]);
    expect(rowsOf(bytes, TRANSLATIONS_INFO_SHEET)).toEqual(
      expect.arrayContaining([
        ["format", "1"],
        ["kind", "translations"],
        ["surveyId", SURVEY.id],
        ["default", "en"],
        ["languages", "en", "de"],
        ["locale", "en-US"],
      ])
    );
  });

  test("writes one row per text with its locator and every language's stored text", () => {
    const rows = rowsOf(exportBytes());
    const byLocator = new Map(rows.map((row) => [row[0], row.slice(1)]));

    expect(byLocator.get("survey > elements[open] > headline")).toEqual([
      "What should we improve?",
      "Was sollen wir verbessern?",
    ]);
    expect(byLocator.get("survey > elements[single] > choices[no] > label")).toEqual(["No", "Nein"]);
    expect(byLocator.get("survey > elements[matrix] > rows[row-price] > label")).toEqual(["Price", "Preis"]);
    expect(byLocator.get("survey > elements[single] > otherOptionPlaceholder")).toEqual([
      "Say more",
      "Erzähl mehr",
    ]);
  });

  test("keeps rich text as HTML instead of flattening it to words", () => {
    const rows = rowsOf(exportBytes());
    const subheader = rows.find((row) => row[0] === "survey > welcomeCard > subheader");

    expect(subheader).toEqual([
      "survey > welcomeCard > subheader",
      "<p>Glad you are <b>here</b></p>",
      "<p>Schön, dass du <b>da</b> bist</p>",
    ]);
  });

  test("writes the Other placeholder when the survey has no stored default for it", () => {
    const survey = structuredClone(SURVEY);
    const single = survey.blocks[0]?.elements.find((element) => element.id === "single") as unknown as {
      otherOptionPlaceholder?: Record<string, string>;
    };
    single.otherOptionPlaceholder = undefined;
    const rows = rowsOf(exportBytes(survey));
    const row = rows.find(
      (candidate) => candidate[0] === "survey > elements[single] > otherOptionPlaceholder"
    );

    expect(row?.[1]).toBe(t("workspace.surveys.edit.please_specify"));
    expect(row?.[2] ?? "").toBe("");
  });
});

describe("translationsFromBook", () => {
  test("reads the languages, rows, raw HTML and Info sheet back", () => {
    const read = translationsFromBook(readBack(exportBytes()));

    expect(read.languages).toEqual([
      { code: "en", canonicalCode: "en-US", header: "English (en) — default", column: 1, isDefault: true },
      { code: "de", canonicalCode: "de-DE", header: "German (de)", column: 2, isDefault: false },
    ]);
    expect(read.info).toMatchObject({
      format: 1,
      kind: "translations",
      surveyId: SURVEY.id,
      defaultCode: "en",
      languages: ["en", "de"],
      locale: "en-US",
    });
    expect(read.rows.find(({ locator }) => locator === "survey > elements[open] > headline")?.cells).toEqual(
      new Map([
        ["en", "What should we improve?"],
        ["de", "Was sollen wir verbessern?"],
      ])
    );
    expect(
      read.rows.find(({ locator }) => locator === "survey > welcomeCard > subheader")?.cells.get("de")
    ).toBe("<p>Schön, dass du <b>da</b> bist</p>");
    expect(read.issues).toEqual([]);
  });

  test("keeps a renamed sheet and a header row below title rows, and ignores the info instructions", () => {
    const edited = editSheet(exportBytes(), TRANSLATIONS_SHEET, (rows) => [
      ["My translations"],
      ["Notes"],
      [],
      ...rows,
    ]);
    const book = readBack(edited);
    const sheet = book.Sheets[TRANSLATIONS_SHEET];
    if (!sheet) throw new Error("No translations sheet");
    book.SheetNames = book.SheetNames.map((name) => (name === TRANSLATIONS_SHEET ? "Translate me" : name));
    book.Sheets["Translate me"] = sheet;
    delete book.Sheets[TRANSLATIONS_SHEET];

    const read = translationsFromBook(book);

    expect(read.rows.length).toBeGreaterThan(0);
    expect(read.languages.map(({ code }) => code)).toEqual(["en", "de"]);
  });

  test("skips a column whose header is not a language code and reports it", () => {
    const bytes = editSheet(exportBytes(), TRANSLATIONS_SHEET, (rows) => {
      rows[0]?.push("Notes");
      rows[1]?.push("Ignore me");
      return rows;
    });
    const read = translationsFromBook(readBack(bytes));

    expect(read.languages.map(({ code }) => code)).toEqual(["en", "de"]);
    expect(read.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "language_skipped",
          params: expect.objectContaining({ header: "Notes", reason: "unknown_code" }),
        }),
      ])
    );
  });

  test("refuses a file with no default marker", () => {
    const bytes = editSheet(exportBytes(), TRANSLATIONS_SHEET, (rows) => {
      if (rows[0]?.[1]) rows[0][1] = "English (en)";
      return rows;
    });

    expect(refusalOf(bytes)).toBe("missing_default");
  });

  test("refuses two columns for one language", () => {
    const bytes = editSheet(exportBytes(), TRANSLATIONS_SHEET, (rows) => {
      rows[0]?.push("Deutsch (de-DE)");
      rows[1]?.push("Nochmal");
      return rows;
    });

    expect(refusalOf(bytes)).toBe("duplicate_language");
  });

  test("refuses two columns marked as the default", () => {
    const bytes = editSheet(exportBytes(), TRANSLATIONS_SHEET, (rows) => {
      rows[0]?.push("French (fr) — default");
      rows[1]?.push("Bonjour");
      return rows;
    });

    expect(refusalOf(bytes)).toBe("duplicate_default");
  });

  test("refuses a survey Excel export as another file type", () => {
    const surveyExport = writeExcelExport({ survey: SURVEY, t, locale: "en-US" });

    expect(refusalOf(surveyExport)).toBe("survey_export");
  });

  test("warns about an Info kind that is not translations instead of refusing the file", () => {
    const bytes = editSheet(exportBytes(), TRANSLATIONS_INFO_SHEET, (rows) => {
      const row = rows.find(([label]) => label === "kind");
      if (row) row[1] = "survey";
      return rows;
    });
    const read = translationsFromBook(readBack(bytes));

    expect(read.rows.length).toBeGreaterThan(0);
    expect(read.issues).toContainEqual(
      expect.objectContaining({
        code: "info_mismatch",
        params: expect.objectContaining({ field: "kind", info: "survey" }),
      })
    );
  });

  test("warns about a format from a newer Formbricks instead of refusing the file", () => {
    const bytes = editSheet(exportBytes(), TRANSLATIONS_INFO_SHEET, (rows) => {
      const row = rows.find(([label]) => label === "format");
      if (row) row[1] = "99";
      return rows;
    });
    const read = translationsFromBook(readBack(bytes));

    expect(read.rows.length).toBeGreaterThan(0);
    expect(read.issues).toContainEqual(
      expect.objectContaining({
        code: "format_unsupported",
        params: expect.objectContaining({ format: "99" }),
      })
    );
  });

  test("reports an Info default that differs from the visible header, keeping the header", () => {
    const bytes = editSheet(exportBytes(), TRANSLATIONS_INFO_SHEET, (rows) => {
      const row = rows.find(([label]) => label === "default");
      if (row) row[1] = "de";
      return rows;
    });
    const read = translationsFromBook(readBack(bytes));

    expect(read.languages.find(({ isDefault }) => isDefault)?.code).toBe("en");
    expect(read.issues).toContainEqual(
      expect.objectContaining({
        code: "info_mismatch",
        params: expect.objectContaining({ field: "default" }),
      })
    );
  });

  test("leaves another tool's Translations tab and Info format row to the document import", () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Question", "Answer"]]), "Sheet1");
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Name", "Value"]]), "Translations");
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["format", "12"]]), "Info");
    const bytes = new Uint8Array(
      XLSX.write(book, { type: "array", bookType: "xlsx", bookSST: true, compression: true })
    );

    expect(readTranslationsBook(readBack(bytes))).toEqual({
      status: "not_translations",
      reason: "not_translations",
    });
  });

  test("asks for the sheet when Info names translations but no parsed sheet has a Locator", () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Question", "Answer"]]), "Sheet1");
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ["kind", "translations"],
        ["format", "1"],
      ]),
      "Info"
    );
    const bytes = new Uint8Array(
      XLSX.write(book, { type: "array", bookType: "xlsx", bookSST: true, compression: true })
    );

    expect(readTranslationsBook(readBack(bytes))).toEqual({
      status: "invalid",
      reason: "missing_sheet",
      recognized: true,
    });
  });

  test("reports a named Translations sheet with no Locator but marks it unrecognized", () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Question", "Answer"]]), "Sheet1");
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([["Language", "German (de) — default"]]),
      "Translations"
    );
    const bytes = new Uint8Array(
      XLSX.write(book, { type: "array", bookType: "xlsx", bookSST: true, compression: true })
    );

    expect(readTranslationsBook(readBack(bytes))).toEqual({
      status: "invalid",
      reason: "missing_locator",
      recognized: false,
    });
  });

  test("keeps the workbook recognizable when Info says translations and the sheet lost its Locator", () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Question", "Answer"]]), "Sheet1");
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([["Language", "German (de) — default"]]),
      "Translations"
    );
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ["kind", "translations"],
        ["format", "1"],
      ]),
      "Info"
    );
    const bytes = new Uint8Array(
      XLSX.write(book, { type: "array", bookType: "xlsx", bookSST: true, compression: true })
    );

    expect(readTranslationsBook(readBack(bytes))).toEqual({
      status: "invalid",
      reason: "missing_locator",
      recognized: true,
    });
  });

  test("ignores an Info sheet past the reader's limits instead of refusing the file", () => {
    const bytes = editSheet(exportBytes(), TRANSLATIONS_INFO_SHEET, () => [
      ["format", "1", ...Array.from({ length: 100 }, (_, index) => `note-${index}`)],
    ]);

    const read = translationsFromBook(readBack(bytes));

    expect(read.rows.length).toBeGreaterThan(0);
    expect(read.info).toBeNull();
  });

  test("refuses a file with no language column besides the default", () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ["Locator", "English (en) — default"],
        ["survey > welcomeCard > headline", "Hello"],
      ]),
      TRANSLATIONS_SHEET
    );
    const bytes = new Uint8Array(
      XLSX.write(book, { type: "array", bookType: "xlsx", bookSST: true, compression: true })
    );

    expect(refusalOf(bytes)).toBe("no_language_columns");
  });

  test("refuses a second Locator column", () => {
    const bytes = editSheet(exportBytes(), TRANSLATIONS_SHEET, (rows) => {
      rows[0]?.push("Locator");
      rows[1]?.push("survey > welcomeCard > headline");
      return rows;
    });

    expect(refusalOf(bytes)).toBe("duplicate_locator");
  });

  test("skips the second of two filled rows for one Locator, and says so", () => {
    const bytes = editSheet(exportBytes(), TRANSLATIONS_SHEET, (rows) => {
      const first = rows[1];
      if (first) rows.splice(1, 0, [...first]);
      return rows;
    });
    const read = translationsFromBook(readBack(bytes));

    expect(read.rows.filter(({ locator }) => locator === "survey > welcomeCard > headline")).toHaveLength(1);
    expect(read.issues).toContainEqual(
      expect.objectContaining({
        code: "locator_skipped",
        locator: "survey > welcomeCard > headline",
        params: expect.objectContaining({ reason: "duplicate" }),
      })
    );
  });

  test("lets a filled row win over an earlier empty duplicate of its Locator", () => {
    const bytes = editSheet(exportBytes(), TRANSLATIONS_SHEET, (rows) => {
      const header = rows[0] ?? [];
      const first = rows[1] ?? [];
      rows.splice(1, 0, [first[0] ?? "", ...header.slice(1).map(() => "")]);
      return rows;
    });
    const read = translationsFromBook(readBack(bytes));

    expect(
      read.rows.find(({ locator }) => locator === "survey > welcomeCard > headline")?.cells.get("en")
    ).toBe("Welcome");
    expect(read.issues).not.toContainEqual(
      expect.objectContaining({
        code: "locator_skipped",
        params: expect.objectContaining({ reason: "duplicate" }),
      })
    );
  });

  test("finds the header below a title row that only says Locator", () => {
    const bytes = editSheet(exportBytes(), TRANSLATIONS_SHEET, (rows) => [["Locator"], ...rows]);
    const read = translationsFromBook(readBack(bytes));

    expect(read.rows.length).toBeGreaterThan(0);
    expect(read.languages.map(({ code }) => code)).toEqual(["en", "de"]);
  });

  test("leaves a named Translations sheet whose Locator column holds no translation rows to the document import", () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Question", "Answer"]]), "Sheet1");
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ["Locator", "Answer"],
        ["some lookup key", "x"],
      ]),
      "Translations"
    );
    const bytes = new Uint8Array(
      XLSX.write(book, { type: "array", bookType: "xlsx", bookSST: true, compression: true })
    );

    expect(readTranslationsBook(readBack(bytes))).toEqual({
      status: "not_translations",
      reason: "not_translations",
    });
  });

  test("finds its locators below blank rows in a named Translations sheet", () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Question", "Answer"]]), "Sheet1");
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ["Locator", "English (en)"],
        ...Array.from({ length: 21 }, () => ["", ""]),
        ["survey > welcomeCard > headline", "Welcome"],
      ]),
      "Translations"
    );
    const bytes = new Uint8Array(
      XLSX.write(book, { type: "array", bookType: "xlsx", bookSST: true, compression: true })
    );

    expect(refusalOf(bytes)).toBe("missing_default");
  });

  test("refuses a named Translations sheet that lost its default marker but holds translation rows", () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Question", "Answer"]]), "Sheet1");
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ["Locator", "English (en)", "German (de)"],
        ["survey > welcomeCard > headline", "Welcome", "Willkommen"],
        ["survey > welcomeCard > subheader", "Hi", "Hallo"],
      ]),
      "Translations"
    );
    const bytes = new Uint8Array(
      XLSX.write(book, { type: "array", bookType: "xlsx", bookSST: true, compression: true })
    );

    expect(refusalOf(bytes)).toBe("missing_default");
  });

  test("reads a translations sheet past the document import's row limit", () => {
    const rows: string[][] = [["Locator", "English (en) — default", "German (de)"]];
    for (let index = 0; index < 5_001; index += 1) {
      rows.push([`survey > elements[e${index}] > headline`, "Hello", "Hallo"]);
    }
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), TRANSLATIONS_SHEET);
    const bytes = new Uint8Array(
      XLSX.write(book, { type: "array", bookType: "xlsx", bookSST: true, compression: true })
    );

    const read = translationsFromBook(readBack(bytes));

    expect(read.rows).toHaveLength(5_001);
  });

  test("truncates a locator echoed into a warning", () => {
    const bytes = editSheet(exportBytes(), TRANSLATIONS_SHEET, (rows) => {
      if (rows[1]) rows[1][0] = "x".repeat(500);
      return rows;
    });
    const read = translationsFromBook(readBack(bytes));

    const issue = read.issues.find(
      ({ code, params }) => code === "locator_skipped" && params?.reason === "invalid"
    );
    expect(issue?.locator).toHaveLength(201);
    expect(issue?.locator?.endsWith("…")).toBe(true);
  });
});
