import {
  choice,
  colors,
  colorsWithOther,
  element,
  i18n,
  response,
  run,
  surveyWith,
} from "./__mocks__/row-builder-fixtures";
import { describe, expect, test } from "vitest";
import { validateSurveyCodes } from "@formbricks/types/surveys/codes";
import { type TAnalysisSurvey, createAnalysisRowBuilder } from "./row-builder";
import type { TAnalysisColumn } from "./types";

describe("ranking", () => {
  const ranking = element({
    id: "e3",
    code: "q3",
    type: "ranking",
    choices: [
      choice("k1", "1", "Price"),
      choice("k2", "2", "Quality"),
      choice("k3", "3", "Speed"),
      choice("other", "98", "Other"),
    ],
  });

  test("one column per option holds the rank given, blank when unranked", () => {
    const { cells } = run([ranking], [response({ e3: ["Speed", "Price"] })]);
    expect(cells()).toMatchObject({ q3_3: 1, q3_1: 2, q3_2: null, q3_98: null });
  });

  test("a ranked Other keeps its rank and its text", () => {
    const { cells } = run([ranking], [response({ e3: ["Price", "Convenience"] })]);
    expect(cells()).toMatchObject({ q3_1: 1, q3_98: 2, q3_98_text: "Convenience" });
  });
});

describe("matrix", () => {
  const matrix = element({
    id: "e4",
    code: "q4",
    type: "matrix",
    rows: [
      { id: "r1", code: "1", label: i18n("Service", "الخدمة") },
      { id: "r2", code: "2", label: i18n("Price", "السعر") },
    ],
    columns: [
      { id: "m1", code: "1", label: i18n("Good", "جيد") },
      { id: "m2", code: "2", label: i18n("Bad", "سيئ") },
    ],
  });

  test("one column per row holding the chosen column's code, looked up by the response language", () => {
    const { names, cells } = run(
      [matrix],
      [response({ e4: { الخدمة: "جيد", السعر: "سيئ" } }, { language: "ar" })]
    );
    expect(names).toEqual(expect.arrayContaining(["q4_1", "q4_2"]));
    expect(cells()).toMatchObject({ q4_1: "1", q4_2: "2" });
  });

  test("default-language answers and unanswered rows", () => {
    expect(run([matrix], [response({ e4: { Service: "Bad" } })]).cells()).toMatchObject({
      q4_1: "2",
      q4_2: null,
    });
  });

  test("a row and a column renamed on the live survey still code answers given before (ADR 0069)", () => {
    const renamed = element({
      id: "e4",
      code: "q4",
      type: "matrix",
      rows: [
        { id: "r1", code: "1", label: i18n("Support", "الدعم"), earlierLabels: { default: ["Service"] } },
        { id: "r2", code: "2", label: i18n("Price", "السعر") },
      ],
      columns: [
        { id: "m1", code: "1", label: i18n("Great", "ممتاز"), earlierLabels: { default: ["Good"] } },
        { id: "m2", code: "2", label: i18n("Bad", "سيئ") },
      ],
    });
    expect(run([renamed], [response({ e4: { Service: "Good" } })]).cells()).toMatchObject({ q4_1: "1" });
  });

  test("a column text that matches nothing is unmapped for that row's column", () => {
    const { cells, reports } = run([matrix], [response({ e4: { Service: "Meh" } })]);
    expect(cells().q4_1).toBe("UNMAPPED:Meh");
    expect(reports[0]).toMatchObject({ column: "q4_1", value: "Meh" });
  });
});

describe("numbers and the Standard cells", () => {
  const nps = element({ id: "n1", code: "nps", type: "nps" });
  const rating = element({ id: "n2", code: "q5", type: "rating", scale: "smiley", range: 5 });
  const csat = element({ id: "n3", code: "q6", type: "csat", scale: "star", range: 5 });
  const ces = element({ id: "n4", code: "q7", type: "ces", scale: "number", range: 7 });
  const age = element({ id: "n5", code: "age", type: "openText", inputType: "number" });
  const free = element({ id: "t1", code: "q8", type: "openText", inputType: "text" });
  const address = element({ id: "t2", code: "q9", type: "address" });
  const cta = element({ id: "t3", type: "cta" });

  test("scale questions and number inputs are numbers, with their range on the column", () => {
    const { cells, builder } = run(
      [nps, rating, csat, ces, age],
      [response({ n1: 9, n2: 4, n3: 5, n4: 7, n5: "42" })]
    );
    expect(cells()).toMatchObject({ nps: 9, q5: 4, q6: 5, q7: 7, age: 42 });
    expect(builder.columns.find((c: TAnalysisColumn) => c.name === "q7")?.scale).toEqual({ range: 7 });
    expect(builder.columns.find((c: TAnalysisColumn) => c.name === "nps")?.scale).toEqual({ range: 10 });
  });

  test("a score of 0 is a number, not blank", () => {
    expect(run([nps], [response({ n1: 0 })]).cells().nps).toBe(0);
  });

  test("a non-numeric score is an UNMAPPED cell and is listed", () => {
    const { cells, reports } = run([age], [response({ n5: "n/a" })]);
    expect(cells().age).toBe("UNMAPPED:n/a");
    expect(reports[0]).toMatchObject({ reason: "not_a_number" });
  });

  test("text, address and the like use the Standard cell under the question code; CTA is left out", () => {
    const { names, cells } = run(
      [free, address, cta],
      [response({ t1: "hello", t2: ["1 Main St", "Doha"] })]
    );
    expect(cells()).toMatchObject({ q8: "hello", q9: "1 Main St; Doha" });
    expect(names).toEqual(["response_id", "language", "outcome", "q8", "q9"]);
  });
});

describe("Embedded Data", () => {
  const field = (name: string, dataType: string, source: string, storageKey: string) => ({
    field: { name, dataType, source, key: null, locked: false },
    link: { storageKey },
  });

  test("typed columns; a name equal to an export column gets an ed_ prefix", () => {
    const embeddedFields = [
      field("outcome", "string", "ingested", "k1"),
      field("visits", "number", "ingested", "k2"),
      field("vip", "boolean", "ingested", "k3"),
      field("score", "number", "computed", "k4"),
    ] as unknown as TAnalysisSurvey["embeddedFields"];
    const builder = createAnalysisRowBuilder({
      survey: surveyWith([colors], { embeddedFields }),
      answers: "codes",
      fields: { embeddedData: true },
    });
    const row = builder.buildRow(
      response({ k1: "x", k2: "7", k3: "true" }, { variables: { k4: 12 } }),
      () => {}
    );
    const byName = Object.fromEntries(builder.columns.map((c, i) => [c.name, row.codes?.[i]]));
    expect(byName).toMatchObject({ ed_outcome: "x", visits: 7, vip: "true", score: 12, outcome: null });
    expect(builder.columns.find((c) => c.name === "visits")?.embedded).toMatchObject({ type: "number" });
  });

  test("a date field set by now() exports its full ISO timestamp, time included (ENG-6935)", () => {
    const embeddedFields = [
      field("checked_in_at", "date", "computed", "k5"),
      field("signup_date", "date", "ingested", "k6"),
    ] as unknown as TAnalysisSurvey["embeddedFields"];
    const builder = createAnalysisRowBuilder({
      survey: surveyWith([colors], { embeddedFields }),
      answers: "codes",
      fields: { embeddedData: true },
    });
    const row = builder.buildRow(
      response({ k6: "2026-11-01" }, { variables: { k5: "2026-11-04T10:12:30.000Z" } }),
      () => {}
    );
    const byName = Object.fromEntries(builder.columns.map((c, i) => [c.name, row.codes?.[i]]));
    // The export's date contract is the stored ISO value: a day stays a day, a timestamp keeps its time.
    expect(byName).toMatchObject({ checked_in_at: "2026-11-04T10:12:30.000Z", signup_date: "2026-11-01" });
    expect(builder.columns.find((c) => c.name === "checked_in_at")?.embedded).toMatchObject({ type: "date" });
  });

  test("a calculated true/false field exports true / false (ENG-6973)", () => {
    const embeddedFields = [
      field("qualified", "boolean", "computed", "k7"),
      field("rejected", "boolean", "computed", "k8"),
    ] as unknown as TAnalysisSurvey["embeddedFields"];
    const builder = createAnalysisRowBuilder({
      survey: surveyWith([colors], { embeddedFields }),
      answers: "codes",
      fields: { embeddedData: true },
    });
    const row = builder.buildRow(response({}, { variables: { k7: true, k8: false } }), () => {});
    const byName = Object.fromEntries(builder.columns.map((c, i) => [c.name, row.codes?.[i]]));
    expect(byName).toMatchObject({ qualified: "true", rejected: "false" });
    expect(builder.columns.find((c) => c.name === "qualified")?.embedded).toMatchObject({ type: "boolean" });
  });
});

describe("column names", () => {
  test("every column of a survey the code validator accepts has its own name", () => {
    const hobbies = element({
      id: "e2",
      code: "q2",
      type: "multipleChoiceMulti",
      choices: [choice("h1", "1", "Reading"), choice("h2", "2", "Chess"), choice("other", "98", "Other")],
    });
    const grid = element({
      id: "e3",
      code: "grid",
      type: "matrix",
      rows: [choice("r1", "a", "Row A"), choice("r2", "b", "Row B")],
      columns: [choice("k1", "1", "Yes"), choice("k2", "2", "No")],
    });
    const elements = [colorsWithOther, hobbies, grid, element({ id: "e4", code: "q2_3", type: "openText" })];

    const { issues, names } = {
      issues: validateSurveyCodes({ blocks: [{ id: "b1", elements }] }),
      names: run(elements, [response({})], { fields: { embeddedData: true } }).names,
    };

    expect(issues).toEqual([]);
    expect(new Set(names).size).toBe(names.length);
  });

  test("the clash the validator refuses (`q2_1` as an option column and as a code) is the one that duplicates", () => {
    const hobbies = element({
      id: "e2",
      code: "q2",
      type: "multipleChoiceMulti",
      choices: [choice("h1", "1", "Reading")],
    });
    const elements = [hobbies, element({ id: "e4", code: "q2_1", type: "openText" })];

    expect(validateSurveyCodes({ blocks: [{ id: "b1", elements }] }).map((issue) => issue.kind)).toEqual([
      "clashes_export_column",
    ]);
  });
});

describe("recall in a headline", () => {
  test("is resolved with its fallback, like the Standard export, not written out as a token", () => {
    const greeting = element({
      id: "e5",
      code: "q5",
      type: "openText",
      headline: i18n("Hi #recall:name/fallback:friend#, how are you?"),
    });
    const { builder } = run([greeting], [response({})], {
      survey: {
        embeddedFields: [
          {
            field: { name: "name", dataType: "string", source: "ingested", key: null, locked: false },
            link: { storageKey: "name" },
          },
        ] as never,
      },
    });
    const headline = builder.columns.find((c) => c.name === "q5")?.question?.headline;
    expect(headline).toBeDefined();
    expect(headline).not.toContain("#recall:");
    expect(headline).toContain("how are you?");
  });
});

describe("not shown (ENG-6936)", () => {
  const hobbies = element({
    id: "e2",
    code: "q2",
    type: "multipleChoiceMulti",
    choices: [choice("h1", "1", "Reading"), choice("h2", "2", "Chess")],
  });
  const answers = { e1: "Red", e2: ["Reading"] };

  test("a question the record lists exports blank, even with an answer stored", () => {
    const { cells } = run([colors, hobbies], [response(answers, { notShown: { elements: ["e2"] } })]);

    expect(cells()).toMatchObject({ q1: "1", q2_1: null, q2_2: null });
  });

  test("every question of a block the record lists exports blank", () => {
    const { cells } = run([colors, hobbies], [response(answers, { notShown: { blocks: ["b1"] } })]);

    expect(cells()).toMatchObject({ q1: null, q2_1: null, q2_2: null });
  });

  test("a response without a record (unknown) keeps the current rule", () => {
    const { cells } = run([colors, hobbies], [response(answers, { notShown: null })]);

    expect(cells()).toMatchObject({ q1: "1", q2_1: 1, q2_2: 0 });
  });
});

describe("option bases (ENG-6937)", () => {
  const services = element({
    id: "e2",
    code: "q2",
    type: "multipleChoiceMulti",
    choices: [
      choice("netflix", "1", "Netflix"),
      choice("disney", "2", "Disney+"),
      choice("apple", "3", "Apple"),
    ],
  });
  const posters = element({
    id: "e3",
    code: "q3",
    type: "pictureSelection",
    allowMulti: true,
    choices: [
      { id: "pa", code: "1", imageUrl: "https://example.com/a.png" },
      { id: "pb", code: "2", imageUrl: "https://example.com/b.png" },
    ],
  });
  const grid = element({
    id: "e4",
    code: "q4",
    type: "matrix",
    rows: [choice("rn", "1", "Netflix"), choice("rd", "2", "Disney+")],
    columns: [choice("cp", "1", "Poor"), choice("cg", "2", "Good"), choice("cf", "3", "Fair")],
  });

  test("a multi-select option column is 1 when picked, 0 when shown but not picked, blank when not shown", () => {
    const { cells } = run(
      [services],
      [response({ e2: ["Netflix"] }, { notShown: { options: { e2: ["apple"] } } })]
    );

    expect(cells()).toMatchObject({ q2_1: 1, q2_2: 0, q2_3: null });
  });

  test("a stored pick of an option the record lists is blank too: it was not shown", () => {
    const { cells } = run(
      [services],
      [response({ e2: ["Netflix", "Apple"] }, { notShown: { options: { e2: ["apple"] } } })]
    );

    expect(cells()).toMatchObject({ q2_1: 1, q2_2: 0, q2_3: null });
  });

  test("multi-select pictures follow the same rule", () => {
    const { cells } = run([posters], [response({ e3: ["pa"] }, { notShown: { options: { e3: ["pb"] } } })]);

    expect(cells()).toMatchObject({ q3_1: 1, q3_2: null });
  });

  test("as one cell, an option not shown is left out of the codes", () => {
    const { cells } = run(
      [services],
      [response({ e2: ["Netflix", "Apple"] }, { notShown: { options: { e2: ["apple"] } } })],
      { multiSelect: "cell" }
    );

    expect(cells()).toMatchObject({ q2: "1" });
  });

  test("matrix cells of rows or columns not shown are blank", () => {
    const { cells } = run(
      [grid],
      [
        response(
          { e4: { Netflix: "Fair", "Disney+": "Good" } },
          { notShown: { rows: { e4: ["rd"] }, columns: { e4: ["cf"] } } }
        ),
      ]
    );

    expect(cells()).toMatchObject({ q4_1: null, q4_2: null });
  });

  test("a response without a record keeps today's rule", () => {
    const { cells } = run([services], [response({ e2: ["Netflix"] }, { notShown: null })]);

    expect(cells()).toMatchObject({ q2_1: 1, q2_2: 0, q2_3: 0 });
  });
  // ENG-6991: a question stored with a prototype-member id, from before such ids were refused.
  test("a question id like `constructor` reads only the record's own keys", () => {
    const legacyId = element({ ...services, id: "constructor" });
    const { cells } = run(
      [legacyId],
      [response({ constructor: ["Netflix"] }, { notShown: { options: { e3: ["pb"] } } })]
    );

    expect(cells()).toMatchObject({ q2_1: 1, q2_2: 0, q2_3: 0 });
  });
});

describe("form fields", () => {
  const form = element({
    id: "form",
    code: "q5",
    type: "formFields",
    headline: i18n("About you", "عنك"),
    fields: [
      { id: "company", code: "firm", label: i18n("Company", "الشركة"), required: true, inputType: "text" },
      { id: "seats", label: i18n("Seats"), required: false, inputType: "number" },
    ],
  });

  test("each field is a column named by its field code, read like open text of its input type", () => {
    const { names, cells, builder } = run(
      [form],
      [
        response({ form: { company: "Acme", seats: "12" } }),
        response({ form: { company: "Acme" } }),
        response({}),
      ]
    );
    expect(names).toEqual(expect.arrayContaining(["firm", "q5_1"]));
    expect(names).not.toContain("q5");
    expect(cells(0)).toMatchObject({ firm: "Acme", q5_1: 12 });
    expect(cells(1)).toMatchObject({ firm: "Acme", q5_1: null });
    expect(cells(2)).toMatchObject({ firm: null, q5_1: null });
    expect(builder.columns.find(({ name }) => name === "firm")?.formField).toEqual({
      id: "company",
      label: "Company",
    });
  });

  test("text and codes are the same cells, as nothing in a form is coded", () => {
    const { rows, names } = run([form], [response({ form: { company: "Acme" } })], { answers: "both" });
    const at = names.indexOf("firm");
    expect(rows[0].codes?.[at]).toBe("Acme");
    expect(rows[0].labels?.[at]).toBe("Acme");
  });
});
