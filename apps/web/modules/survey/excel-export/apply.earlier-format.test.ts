import { describe, expect, test } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  DE,
  EN,
  SURVEY,
  added,
  elementOf,
  elementsOf,
  exported,
  importSheet,
  questionByCode,
} from "./__fixtures__/apply-sheet";
import { toEarlierExcelExport } from "./__fixtures__/earlier-export";
import { rowOf } from "./__fixtures__/edit-sheet";

describe("applyExcelExport: an export 6.2 wrote (format 1, ENG-7065)", () => {
  const earlier = (survey: TSurvey = SURVEY) =>
    toEarlierExcelExport(exported(survey), {
      surveyId: survey.id,
      updatedAt: new Date(survey.updatedAt).toISOString(),
    });

  test("keeps every question and text of a sheet as it was exported", async () => {
    const applied = await importSheet((rows) => rows, { bytes: earlier() });

    expect(elementsOf(applied.survey)).toHaveLength(elementsOf(SURVEY).length);
    expect(applied.survey.blocks).toEqual(SURVEY.blocks);
    expect(applied.survey.welcomeCard).toEqual(SURVEY.welcomeCard);
    expect(applied.survey.endings).toEqual(SURVEY.endings);
    expect(applied.issues).toEqual([{ code: "texts_updated", severity: "info", params: { count: 0 } }]);
  });

  test("writes its edited cells into their texts, in each language, the default's included", async () => {
    const applied = await importSheet(
      (rows) => {
        rows[rowOf(rows, "element.open.placeholder")][DE] = "Schreib hier";
        rows[rowOf(rows, "element.single.choice.no.label")][EN] = "Nope";
        return rows;
      },
      { bytes: earlier() }
    );

    expect(elementOf(applied.survey, "open").placeholder).toEqual({
      default: "Type here",
      de: "Schreib hier",
    });
    expect((elementOf(applied.survey, "single").choices as { label: unknown }[])[1].label).toEqual({
      default: "Nope",
      de: "Nein",
    });
    expect(applied.issues[0]).toEqual({ code: "texts_updated", severity: "info", params: { count: 2 } });
  });

  test("adds a question from a row whose Type it reads, as this version's export does", async () => {
    const applied = await importSheet((rows) => [...rows, added("new_q", "Free text", "New?", "Neu?")], {
      bytes: earlier(),
    });

    expect(questionByCode(applied.survey, "new_q")).toMatchObject({
      type: "openText",
      headline: { default: "New?", de: "Neu?" },
    });
  });

  test("writes the one text column of a survey without languages into its default text", async () => {
    const plain = { ...structuredClone(SURVEY), languages: [] } as TSurvey;
    const applied = await importSheet(
      (rows) => {
        rows[rowOf(rows, "element.open.placeholder")][EN] = "Write here";
        return rows;
      },
      { survey: plain, bytes: earlier(plain) }
    );

    expect((elementOf(applied.survey, "open").placeholder as Record<string, string>).default).toBe(
      "Write here"
    );
    expect(applied.issues).toEqual([{ code: "texts_updated", severity: "info", params: { count: 1 } }]);
  });

  test("reports a language the survey gained after a 6.2 export as having no column", async () => {
    const plain = { ...structuredClone(SURVEY), languages: [] } as TSurvey;
    const applied = await importSheet(
      (rows) => {
        rows[rowOf(rows, "element.open.placeholder")][EN] = "Write here";
        return rows;
      },
      { bytes: earlier(plain) }
    );

    expect(elementOf(applied.survey, "open").placeholder).toEqual({
      default: "Write here",
      de: "Hier tippen",
    });
    expect(applied.issues).toEqual(
      expect.arrayContaining([
        {
          code: "sheet_language_skipped",
          severity: "warning",
          params: { code: "de", cause: "column_missing" },
        },
      ])
    );
  });

  test("never writes a column a reviewer added to a survey without languages into its text, and reports it", async () => {
    const plain = { ...structuredClone(SURVEY), languages: [] } as TSurvey;
    const applied = await importSheet(
      (rows) =>
        rows.map((row, index) => {
          if (index === 0) return [...row, "Deutsch (de) – Entwurf", "Notes (internal)", "Notes (default)"];
          const extendedRow = [...row, "Übersetzung", "a note", "another note"];
          if (row[0] === "element.open.placeholder") extendedRow[EN] = "Write here";
          return extendedRow;
        }),
      { survey: plain, bytes: earlier(plain) }
    );

    expect((elementOf(applied.survey, "open").placeholder as Record<string, string>).default).toBe(
      "Write here"
    );
    expect(elementOf(applied.survey, "open").headline).toEqual(elementOf(plain, "open").headline);
    expect(applied.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "sheet_language_skipped",
          params: { code: "de", cause: "not_in_survey" },
        }),
        expect.objectContaining({
          code: "sheet_language_skipped",
          params: { code: "internal", cause: "not_in_survey" },
        }),
      ])
    );
    expect(applied.issues[0]).toEqual({ code: "texts_updated", severity: "info", params: { count: 1 } });
  });

  test("never writes a column a reviewer added to a survey with languages, and reports it", async () => {
    const applied = await importSheet(
      (rows) =>
        rows.map((row, index) => {
          if (index === 0) return [...row, "Notes (internal) by Anna"];
          const extendedRow = [...row, "a note"];
          if (row[0] === "element.open.placeholder") extendedRow[DE] = "Schreib hier";
          return extendedRow;
        }),
      { bytes: earlier() }
    );

    expect(elementOf(applied.survey, "open").placeholder).toEqual({
      default: "Type here",
      de: "Schreib hier",
    });
    expect(elementOf(applied.survey, "open").headline).toEqual(elementOf(SURVEY, "open").headline);
    expect(applied.issues).toEqual(
      expect.arrayContaining([
        {
          code: "sheet_language_skipped",
          severity: "warning",
          params: { code: "internal", cause: "not_in_survey" },
        },
      ])
    );
  });

  test("writes the default language's column into the default text when the survey lost its languages after the export", async () => {
    const plain = { ...structuredClone(SURVEY), languages: [] } as TSurvey;
    const applied = await importSheet(
      (rows) => {
        rows[rowOf(rows, "element.open.placeholder")][EN] = "Write here";
        return rows;
      },
      { survey: plain, bytes: earlier() }
    );

    expect((elementOf(applied.survey, "open").placeholder as Record<string, string>).default).toBe(
      "Write here"
    );
    expect(applied.issues).toEqual(
      expect.arrayContaining([
        {
          code: "sheet_language_skipped",
          severity: "warning",
          params: { code: "de", cause: "not_in_survey" },
        },
      ])
    );
  });

  test("leaves out a second column for the default text rather than writing over it, and reports it", async () => {
    // A survey that had no languages when 6.2 exported it, and has since gained English as its default: a
    // reviewer's English column would write the same texts as the Text column.
    const plain = { ...structuredClone(SURVEY), languages: [] } as TSurvey;
    const applied = await importSheet(
      (rows) =>
        rows.map((row, index) => {
          if (index === 0) return [...row, "English (en)"];
          const extendedRow = [...row, "overwritten"];
          if (row[0] === "element.open.placeholder") extendedRow[EN] = "Write here";
          return extendedRow;
        }),
      { bytes: earlier(plain) }
    );

    expect((elementOf(applied.survey, "open").placeholder as Record<string, string>).default).toBe(
      "Write here"
    );
    expect(JSON.stringify(applied.survey)).not.toContain("overwritten");
    expect(applied.issues).toEqual(
      expect.arrayContaining([
        { code: "sheet_language_skipped", severity: "warning", params: { code: "en", cause: "duplicate" } },
      ])
    );
  });

  test("never writes a Text column a reviewer put in front of the marked default, and reports it", async () => {
    const applied = await importSheet(
      (rows) =>
        rows.map((row, index) => [
          ...row.slice(0, 3),
          index === 0 ? "Text" : "Check the wording",
          ...row.slice(3),
        ]),
      { bytes: earlier() }
    );

    expect(applied.survey.blocks).toEqual(SURVEY.blocks);
    expect(JSON.stringify(applied.survey)).not.toContain("Check the wording");
    expect(applied.issues).toEqual(
      expect.arrayContaining([
        {
          code: "sheet_language_skipped",
          severity: "warning",
          params: { code: "Text", cause: "duplicate" },
        },
      ])
    );
  });

  test("reports a second column for a language rather than ignoring its edits silently", async () => {
    const applied = await importSheet(
      (rows) => rows.map((row, index) => [...row, index === 0 ? `${row[DE]} – geprüft` : "geprüft"]),
      { bytes: earlier() }
    );

    expect(applied.survey.blocks).toEqual(SURVEY.blocks);
    expect(JSON.stringify(applied.survey)).not.toContain("geprüft");
    expect(applied.issues).toEqual(
      expect.arrayContaining([
        {
          code: "sheet_language_skipped",
          severity: "warning",
          params: { code: "German (de) – geprüft", cause: "duplicate" },
        },
      ])
    );
  });

  test("writes neither of two look-alike columns for a language over its texts, and reports both", async () => {
    // Excel inserts a column to the left, so a reviewer's "Comments (de)" lands in front of "German (de)".
    const applied = await importSheet(
      (rows) =>
        rows.map((row, index) => [
          ...row.slice(0, DE),
          index === 0 ? "Comments (de)" : "Check the wording",
          ...row.slice(DE),
        ]),
      { bytes: earlier() }
    );

    expect(applied.survey.blocks).toEqual(SURVEY.blocks);
    expect(JSON.stringify(applied.survey)).not.toContain("Check the wording");
    // One line names both headers; the language is not also reported as having no column.
    expect(applied.issues.filter(({ code }) => code === "sheet_language_skipped")).toEqual([
      {
        code: "sheet_language_skipped",
        severity: "warning",
        params: { code: "de", cause: "ambiguous", headers: "Comments (de) · German (de)" },
      },
    ]);
  });

  test("still applies an export whose default column a reviewer copied, writing neither copy", async () => {
    const applied = await importSheet(
      (rows) =>
        rows.map((row, index) => [
          ...row.slice(0, DE),
          index === 0 ? row[DE - 1] : "A rewrite",
          ...row.slice(DE),
        ]),
      { bytes: earlier() }
    );

    expect(applied.survey.blocks).toEqual(SURVEY.blocks);
    expect(JSON.stringify(applied.survey)).not.toContain("A rewrite");
    expect(applied.issues.filter(({ code }) => code === "sheet_language_skipped")).toEqual([
      {
        code: "sheet_language_skipped",
        severity: "warning",
        params: {
          code: "en",
          cause: "ambiguous",
          headers: "English (en) — default · English (en) — default",
        },
      },
    ]);
  });

  test("reports two columns naming a code the survey lacks as not in the survey, not as a tie", async () => {
    const applied = await importSheet(
      (rows) =>
        rows.map((row, index) => [
          ...row,
          ...(index === 0 ? ["Notes (internal)", "Todo (internal)"] : ["a", "b"]),
        ]),
      { bytes: earlier() }
    );

    expect(applied.issues.filter(({ code }) => code === "sheet_language_skipped")).toEqual([
      {
        code: "sheet_language_skipped",
        severity: "warning",
        params: { code: "internal", cause: "not_in_survey" },
      },
    ]);
  });

  test("echoes no code or header from the file past the report's limit", async () => {
    const long = "x".repeat(200);
    const applied = await importSheet(
      (rows) =>
        rows.map((row, index) => [
          ...row,
          ...(index === 0 ? [`Note (${long})`, `${long} (de) – geprüft`, `${long} (de)`] : ["a", "b", "c"]),
        ]),
      { bytes: earlier() }
    );

    // One header left unread (`duplicate`), one that ties with German's (`ambiguous`, both headers echoed).
    const causes = applied.issues.map(({ params }) => params?.cause).filter(Boolean);
    expect(causes).toEqual(expect.arrayContaining(["duplicate", "ambiguous"]));
    const params = applied.issues.flatMap(({ params: issueParams }) =>
      Object.values(issueParams ?? {}).flatMap((value) => String(value).split(" · "))
    );
    expect(params.every((value) => value.length <= 100)).toBe(true);
    // A parenthesised part longer than a language tag names no language, so that column is not reported at all.
    expect(JSON.stringify(applied.issues)).not.toContain("Note (");
  });

  test("reports a language whose column lost its code, rather than dropping its edits silently", async () => {
    const applied = await importSheet(
      (rows) =>
        rows.map((row, index) => (index === 0 ? row.with(DE, "German – reviewed") : row.with(DE, "geprüft"))),
      { bytes: earlier() }
    );

    expect(applied.survey.blocks).toEqual(SURVEY.blocks);
    expect(applied.issues).toEqual(
      expect.arrayContaining([
        {
          code: "sheet_language_skipped",
          severity: "warning",
          params: { code: "de", cause: "column_missing" },
        },
      ])
    );
  });
});
