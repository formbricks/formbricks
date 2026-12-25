import { describe, expect, test } from "vitest";
import { validateSurveyCodes } from "@formbricks/types/surveys/codes";
import { V3_SURVEY_MAX_BLOCKS } from "@/app/api/v3/surveys/schemas";
import {
  DE,
  EN,
  SURVEY,
  added,
  codes,
  elementOf,
  elementsOf,
  exported,
  germanT,
  importSheet,
  questionByCode,
} from "./__fixtures__/apply-sheet";
import { rowOf } from "./__fixtures__/edit-sheet";
import type { TExcelExportField } from "./labels";
import { setField } from "./set-field";

test("an unknown field on an added row leaves the question unchanged", () => {
  const question = structuredClone(elementOf(SURVEY, "open"));
  const field = { kind: "section" } as unknown as TExcelExportField;
  expect(() => setField(question, field, { default: "New text" }, false)).toThrow(
    "Unhandled Excel export field"
  );
  expect(question).toEqual(elementOf(SURVEY, "open"));
});

describe("applyExcelExport: added rows", () => {
  /** The rows with `added` inserted right after the last row of question `afterId`. */
  const insertAfter = (rows: string[][], afterId: string, ...extra: string[][]) => {
    const last = rows.findLastIndex((row) => row[0].startsWith(`element.${afterId}.`));
    return [...rows.slice(0, last + 1), ...extra, ...rows.slice(last + 1)];
  };

  test("adds a question in its own block after the question above it, with its options and translations", async () => {
    const applied = await importSheet((rows) =>
      insertAfter(
        rows,
        "single",
        added("Q9", "Single-Select", "Favourite colour?", "Lieblingsfarbe?"),
        added("Q9", "Choice 1", "Green", "Grün"),
        // Without a Question ID, a field row belongs to the question above it.
        added("", "Choice 2", "Yellow")
      )
    );

    expect(applied.survey.blocks.map((block) => block.id)).toEqual([
      "block-1",
      applied.survey.blocks[1].id,
      ...SURVEY.blocks.slice(1).map((block) => block.id),
    ]);
    const { elements } = applied.survey.blocks[1];
    expect(elements).toHaveLength(1);
    const [question] = elements;
    expect(question.id.toLowerCase()).not.toBe("q9");
    expect(question).toMatchObject({
      type: "multipleChoiceSingle",
      code: "q9",
      headline: { default: "Favourite colour?", de: "Lieblingsfarbe?" },
      choices: [{ label: { default: "Green", de: "Grün" } }, { label: { default: "Yellow" } }],
    });
    expect(applied.survey.blocks[1].buttonLabel).toEqual({ default: "Next" });
    expect(codes(applied)).toEqual(expect.arrayContaining(["sheet_question_added", "sheet_option_added"]));
  });

  test("keeps sheet references distinct when a code is taken or invalid", async () => {
    const applied = await importSheet((rows) => [
      ...rows,
      // "open" is an existing question's ID. "123" cannot start a question code.
      added("OPEN", "Single-Select", "Pick a day"),
      added("123", "Free text", "Why?"),
      added("OPEN", "Free text", "Duplicate reference"),
      added("OPEN", "Choice 1", "Monday"),
      added("OPEN", "Choice 2", "Tuesday"),
    ]);

    const questions = elementsOf(applied.survey).slice(elementsOf(SURVEY).length);
    expect(questions).toMatchObject([
      {
        code: expect.stringMatching(/^q\d+$/),
        choices: [{ label: { default: "Monday" } }, { label: { default: "Tuesday" } }],
      },
      { code: expect.stringMatching(/^q\d+$/), headline: { default: "Why?" } },
    ]);
    expect(questions.map(({ id }) => id)).not.toContain("OPEN");
    expect(questions.map(({ id }) => id)).not.toContain("123");
    expect(applied.issues).toContainEqual(
      expect.objectContaining({
        code: "sheet_row_skipped",
        params: expect.objectContaining({ cause: "id_taken" }),
      })
    );
  });

  test("reserves an explicit code before giving earlier unnamed rows their defaults", async () => {
    const survey = structuredClone(SURVEY);
    survey.blocks = survey.blocks.slice(0, 1);
    elementOf(survey, "open").code = "q7";
    elementOf(survey, "single").code = "q8";

    const applied = await importSheet(
      (rows) => [...rows, added("", "Free text", "Unnamed"), added("Q9", "Free text", "Named")],
      { survey }
    );

    expect(questionByCode(applied.survey, "q9")?.headline.default).toBe("Named");
    expect(questionByCode(applied.survey, "q10")?.headline.default).toBe("Unnamed");
  });

  test("keeps existing export columns when a new question's answers would duplicate one", async () => {
    const survey = structuredClone(SURVEY);
    const multi = elementOf(survey, "multi");
    multi.code = "fruit";
    Object.assign((multi.choices as object[])[0], { code: "red_1" });
    // Both would export fruit_red_1, even though their question codes differ.
    const applied = await importSheet(
      (rows) =>
        insertAfter(
          rows,
          "single",
          added("Fruit_Red", "multipleChoiceMulti", "Select fruit"),
          added("Fruit_Red", "Choice 1", "Apple"),
          added("Fruit_Red", "Choice 2", "Cherry")
        ),
      { survey }
    );

    expect(applied.survey.blocks[1].elements[0].id).not.toBe("Fruit_Red");
    expect(applied.survey.blocks[1].elements[0]).toMatchObject({
      code: expect.stringMatching(/^q\d+$/),
      headline: { default: "Select fruit" },
    });
    expect(elementOf(applied.survey, "multi")).toMatchObject({ code: "fruit" });
    expect(validateSurveyCodes(applied.survey)).toEqual([]);
  });

  test("reads a question type named in the export's language, or by its id", async () => {
    const applied = await importSheet(
      (rows) =>
        insertAfter(
          rows,
          "open",
          added("q_de", "Freitext", "Noch etwas?"),
          added("q_id", "nps", "How likely?")
        ),
      { bytes: exported(SURVEY, germanT, "de-DE") }
    );

    expect(questionByCode(applied.survey, "q_de")?.type).toBe("openText");
    expect(questionByCode(applied.survey, "q_id")?.type).toBe("nps");
  });

  test("adds an option to an existing question, before its Other option", async () => {
    const applied = await importSheet((rows) =>
      insertAfter(rows, "single", added("single", "Choice 4", "Maybe", "Vielleicht"))
    );

    expect(
      (elementOf(applied.survey, "single").choices as { id: string; label: unknown }[]).map((c) => c.label)
    ).toEqual([
      { default: "Yes", de: "Ja" },
      { default: "No", de: "Nein" },
      { default: "Maybe", de: "Vielleicht" },
      { default: "Other", de: "Andere" },
    ]);
  });

  test("adds matrix rows and columns, and a field the question did not have", async () => {
    const applied = await importSheet((rows) =>
      insertAfter(
        rows,
        "matrix",
        added("matrix", "Row 3", "Support"),
        added("matrix", "Column 3", "Great"),
        added("multi", "Subheader", "Pick all that apply\nOr none")
      )
    );

    const matrix = elementOf(applied.survey, "matrix");
    expect((matrix.rows as { label: unknown }[]).at(-1)?.label).toEqual({ default: "Support" });
    expect((matrix.columns as { label: unknown }[]).at(-1)?.label).toEqual({ default: "Great" });
    expect(elementOf(applied.survey, "multi").subheader).toEqual({
      default: "<p>Pick all that apply</p><p>Or none</p>",
    });
  });

  test("keeps the first 20 fields of a longer form and refuses the rest row by row", async () => {
    const fields = Array.from({ length: 21 }, (_, index) =>
      added("", `Field ${String(index + 1)}`, `Label ${String(index + 1)}`)
    );
    const applied = await importSheet((rows) =>
      insertAfter(rows, "matrix", added("org", "Form fields", "Your organization"), ...fields)
    );

    expect(questionByCode(applied.survey, "org")).toHaveProperty("fields.length", 20);
    expect(applied.issues.filter(({ code }) => code === "sheet_row_skipped")).toEqual([
      expect.objectContaining({ params: expect.objectContaining({ cause: "invalid_question" }) }),
    ]);
  });

  test("adds a Form fields question from its field rows, and a field to it by the next row's name", async () => {
    const applied = await importSheet((rows) =>
      insertAfter(
        rows,
        "matrix",
        added("org", "Form fields", "Your organization"),
        added("org", "Field 1", "Organization name", "Name der Organisation"),
        added("", "Field 2", "Website"),
        added("matrix", "Field 1", "Not a form")
      )
    );

    const form = questionByCode(applied.survey, "org");
    expect(form).toHaveProperty("type", "formFields");
    expect(form).toHaveProperty("fields", [
      expect.objectContaining({
        code: "org_1",
        label: { default: "Organization name", de: "Name der Organisation" },
        inputType: "text",
        required: false,
      }),
      expect.objectContaining({ code: "org_2", label: { default: "Website" } }),
    ]);
    expect(applied.issues).toContainEqual(
      expect.objectContaining({
        code: "sheet_row_skipped",
        params: expect.objectContaining({ cause: "field_not_in_question" }),
      })
    );
  });

  test("skips the rows it cannot read, saying why, and adds nothing for them", async () => {
    const applied = await importSheet((rows) =>
      insertAfter(
        rows,
        "single",
        added("x1", "Not a type", "Huh?"),
        added("x2", "Picture selection", "Which picture?"),
        added("__proto__", "Free text", "Not an id"),
        added("open", "Free text", "Taken id"),
        added("x3", "Free text", ""),
        added("nowhere", "Choice 1", "Lost option"),
        added("open", "Choice 1", "Not a choice question"),
        added("nps", "Lower label", "Already has one")
      )
    );

    expect(applied.survey.blocks).toEqual(
      expect.arrayContaining(SURVEY.blocks.map((block): unknown => expect.objectContaining({ id: block.id })))
    );
    expect(elementsOf(applied.survey)).toHaveLength(elementsOf(SURVEY).length);
    expect(
      applied.issues.filter((issue) => issue.code === "sheet_row_skipped").map((issue) => issue.params?.cause)
    ).toEqual([
      "unknown_type",
      "unsupported_type",
      "id_invalid",
      "id_taken",
      "no_text",
      "no_question",
      "field_not_in_question",
      "field_taken",
    ]);
  });

  test("leaves out a question that would not be valid, with its block, and keeps the rest", async () => {
    // A choice question with no options is not a question the survey can hold.
    const applied = await importSheet((rows) =>
      insertAfter(
        rows,
        "single",
        added("OK_TEXT", "Single-Select", "Pick?"),
        added("ok_text", "Free text", "Fine?")
      )
    );

    expect(elementsOf(applied.survey).map((element) => element.headline.default)).not.toContain("Pick?");
    expect(questionByCode(applied.survey, "ok_text")?.type).toBe("openText");
    expect(applied.survey.blocks).toHaveLength(SURVEY.blocks.length + 1);
    expect(applied.issues).toContainEqual(
      expect.objectContaining({
        code: "sheet_row_skipped",
        params: expect.objectContaining({ cause: "invalid_question" }),
      })
    );
  });

  test("puts back only the addition that would break a question the survey had, keeping the question's edited texts", async () => {
    // A ranking question holds at most 25 options: the 24th added is one too many.
    const applied = await importSheet((rows) => {
      rows[rowOf(rows, "element.ranking.headline")][DE] = "Ordne neu";
      return insertAfter(
        rows,
        "ranking",
        ...Array.from({ length: 24 }, (_, index) =>
          added("ranking", `Choice ${index + 3}`, `Option ${index}`)
        )
      );
    });

    const ranking = elementOf(applied.survey, "ranking");
    expect(ranking.headline.de).toBe("Ordne neu");
    expect(ranking.choices).toHaveLength(25);
    expect(applied.issues[0]).toEqual({ code: "texts_updated", severity: "info", params: { count: 1 } });
    expect(applied.issues.filter((issue) => issue.code === "sheet_option_added")).toHaveLength(23);
    expect(applied.issues).toContainEqual(
      expect.objectContaining({
        code: "sheet_row_skipped",
        params: expect.objectContaining({ cause: "invalid_question" }),
      })
    );
  });

  test("writes the edits below an added question into their own texts, not into the question that moved there", async () => {
    // The new question's block goes in front of block-2, so every block-2 text moves one block down.
    const applied = await importSheet((rows) => {
      const edited = insertAfter(rows, "single", added("inserted", "Free text", "Inserted?", "Eingefügt?"));
      edited[rowOf(edited, "element.multi.headline")][EN] = "Which ones?";
      edited[rowOf(edited, "element.multi.headline")][DE] = "Welche?";
      edited[rowOf(edited, "element.nps.lowerLabel")][DE] = "Gar nicht";
      edited[rowOf(edited, "element.rating.lowerLabel")][DE] = "Mies";
      return edited;
    });

    expect(questionByCode(applied.survey, "inserted")?.headline).toEqual({
      default: "Inserted?",
      de: "Eingefügt?",
    });
    expect(elementOf(applied.survey, "multi").headline).toEqual({ default: "Which ones?", de: "Welche?" });
    expect((elementOf(applied.survey, "nps").lowerLabel as Record<string, string>).de).toBe("Gar nicht");
    expect((elementOf(applied.survey, "rating").lowerLabel as Record<string, string>).de).toBe("Mies");
    expect(applied.issues[0]).toEqual({ code: "texts_updated", severity: "info", params: { count: 3 } });
  });

  test("writes an Other edit below an added option into Other, not into the option that took its place", async () => {
    const applied = await importSheet((rows) => {
      const no = rowOf(rows, "element.single.choice.no.label");
      const edited = [
        ...rows.slice(0, no + 1),
        added("single", "Choice 3", "Maybe", "Vielleicht"),
        ...rows.slice(no + 1),
      ];
      edited[rowOf(edited, "element.single.choice.other.label")][EN] = "Something else";
      edited[rowOf(edited, "element.single.choice.other.label")][DE] = "Etwas anderes";
      return edited;
    });

    expect(
      (elementOf(applied.survey, "single").choices as { id: string; label: unknown }[]).map(
        ({ id, label }) => (id === "other" ? { id, label } : label)
      )
    ).toEqual([
      { default: "Yes", de: "Ja" },
      { default: "No", de: "Nein" },
      { default: "Maybe", de: "Vielleicht" },
      { id: "other", label: { default: "Something else", de: "Etwas anderes" } },
    ]);
  });

  test("keeps writing a question's texts after one of its additions was undone", async () => {
    // The 24th added option is one too many for a ranking question; the option rows below it still apply.
    const applied = await importSheet((rows) => {
      const headline = rowOf(rows, "element.ranking.headline");
      const edited = [
        ...rows.slice(0, headline + 1),
        ...Array.from({ length: 24 }, (_, index) =>
          added("ranking", `Choice ${index + 3}`, `Option ${index}`)
        ),
        ...rows.slice(headline + 1),
      ];
      const firstChoice = edited.findIndex((row) => row[0].startsWith("element.ranking.choice."));
      edited[firstChoice][DE] = "Erste";
      return edited;
    });

    const ranking = elementOf(applied.survey, "ranking");
    expect(ranking.choices).toHaveLength(25);
    expect((ranking.choices as { label: Record<string, string> }[])[0].label.de).toBe("Erste");
    expect(applied.issues[0]).toEqual({ code: "texts_updated", severity: "info", params: { count: 1 } });
  });

  test("adds no question past the most blocks a survey holds", async () => {
    const full = structuredClone(SURVEY);
    const [first] = full.blocks;
    full.blocks = [
      ...full.blocks,
      ...Array.from({ length: V3_SURVEY_MAX_BLOCKS - full.blocks.length }, (_, index) => ({
        ...structuredClone(first),
        id: `filler-${index}`,
        elements: [],
      })),
    ];

    const applied = await importSheet((rows) => [...rows, added("one_more", "Free text", "One more?")], {
      survey: full,
    });

    expect(applied.survey.blocks).toHaveLength(V3_SURVEY_MAX_BLOCKS);
    expect(applied.issues).toContainEqual(
      expect.objectContaining({
        code: "sheet_row_skipped",
        params: expect.objectContaining({ cause: "survey_full" }),
      })
    );
  });

  test("never removes a question, an option or a text", async () => {
    const applied = await importSheet((rows) => [rows[0], rows[rowOf(rows, "element.open.headline")]]);

    expect(elementsOf(applied.survey)).toEqual(elementsOf(SURVEY));
  });
});
