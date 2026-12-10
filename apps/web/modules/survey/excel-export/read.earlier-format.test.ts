import { describe, expect, test } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { EVERY_TEXT_SURVEY } from "@/modules/survey/lib/__fixtures__/every-text-survey";
import { toEarlierExcelExport } from "./__fixtures__/earlier-export";
import { editExcelExport } from "./__fixtures__/edit-sheet";
import { readExportBytes, refusalOf } from "./__fixtures__/read-export";
import { createIcuTranslate } from "./__fixtures__/translate";
import { readEarlierLanguageHeader } from "./format";
import { writeExcelExport } from "./write";

const t = createIcuTranslate("en-US");
const exported = () => writeExcelExport({ survey: EVERY_TEXT_SURVEY, t, locale: "en-US" });
const read = readExportBytes;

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
    // A copy of the text column under 6.2's own header names no code: never read, and reported.
    const textCopy = read(
      earlier(
        editExcelExport(bytes, (rows) => rows.map((row, index) => [...row, index === 0 ? "Text" : "x"]))
      )
    );
    expect(textCopy.languages).toEqual([{ code: "default", column: 3 }]);
    expect(textCopy.ignoredColumns).toEqual(["Text"]);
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
    expect(sheet.languages).toEqual([
      { code: "en", column: 3 },
      { code: "de", column: null },
    ]);
    expect(sheet.ambiguousColumns).toEqual([{ code: "de", headers: ["Comments (de)", "German (de)"] }]);
    expect(sheet.ignoredColumns).toEqual([]);
    // The same with the comment column on the right: which one is the export's is a guess either way.
    const after = earlier(
      editExcelExport(exported(), (rows) =>
        rows.map((row, index) => [...row, index === 0 ? "Comments (de)" : "Check this"])
      )
    );
    expect(read(after).languages).toEqual([
      { code: "en", column: 3 },
      { code: "de", column: null },
    ]);
    expect(read(after).ambiguousColumns).toEqual([{ code: "de", headers: ["German (de)", "Comments (de)"] }]);
  });

  test("still reads an export whose default column was copied, reading neither copy of it", () => {
    const copied = earlier(
      editExcelExport(exported(), (rows) => rows.map((row) => [...row.slice(0, 4), row[3], ...row.slice(4)]))
    );

    const sheet = read(copied);
    expect(sheet.languages).toEqual([
      { code: "en", column: null },
      { code: "de", column: 5 },
    ]);
    expect(sheet.ambiguousColumns).toEqual([
      { code: "en", headers: ["English (en) — default", "English (en) — default"] },
    ]);
    expect(sheet.locales).toEqual(["en-US"]);
  });

  test("tells no default text from two languages marked as the default", () => {
    const twoDefaults = earlier(
      editExcelExport(exported(), (rows) =>
        rows.map((row, index) => (index === 0 ? row.with(4, `${row[4]} — default`) : row))
      )
    );

    expect(refusalOf(() => read(twoDefaults))).toBe("not_recognized");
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
    ["Note (" + "x".repeat(36) + ")", null],
    ["Text", null],
    ["Logic", null],
    ["()", null],
  ])("%s", (header, expected) => {
    expect(readEarlierLanguageHeader(header)).toEqual(expected);
  });
});
