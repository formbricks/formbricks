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
import { createAnalysisRowBuilder } from "./row-builder";

/** A column of a one-question export with multi-selects written as one cell. */
const cellLayoutColumn = (questionElement: Record<string, unknown>, name: string) =>
  createAnalysisRowBuilder({
    survey: surveyWith([questionElement]),
    answers: "codes",
    multiSelect: "cell",
    fields: {},
  }).columns.find((column) => column.name === name);

describe("response columns", () => {
  test("response_id, language and outcome are always there; others only when selected", () => {
    const { names, cells } = run([colors], [response({ e1: "Red" }, { outcome: "lowQuality" })]);
    expect(names.slice(0, 3)).toEqual(["response_id", "language", "outcome"]);
    expect(cells()).toMatchObject({ response_id: "r1", language: "en", outcome: "lowQuality" });
    expect(names).not.toContain("timestamp");
  });

  test("the metadata fields do not add a second language column", () => {
    const { names } = run([colors], [response({ e1: "Red" })], { fields: { metadata: true } });
    expect(names.filter((name) => name.endsWith("language"))).toEqual(["language"]);
    expect(names).toContain("country");
  });

  test("selected fields add timestamp, finished, tags, contact and quotas columns", () => {
    const builder = createAnalysisRowBuilder({
      survey: surveyWith([colors]),
      answers: "codes",
      fields: { timestamp: true, finished: true, tags: true, contact: true, quotas: true },
      isQuotasAllowed: true,
    });
    const row = builder.buildRow(
      response({}, { tags: ["a", "b"], contact: { id: "c1", userId: "u1" }, quotas: ["Q1"] }),
      () => {}
    );
    const byName = Object.fromEntries(builder.columns.map((c, i) => [c.name, row.codes?.[i]]));
    expect(byName).toMatchObject({
      timestamp: "2026-01-02 03:04:05 UTC",
      finished: 1,
      tags: "a, b",
      user_id: "u1",
      contact_id: "c1",
      quotas: "Q1",
    });
  });

  test("contact attributes are one text column each, read from the response's own attributes", () => {
    const builder = createAnalysisRowBuilder({
      survey: surveyWith([colors]),
      answers: "codes",
      fields: { contactAttributes: true },
      contactAttributeKeys: ["plan", "firstName", "seats"],
    });
    const row = builder.buildRow(response({}, { contactAttributes: { plan: "pro", seats: 5 } }), () => {});
    const byName = Object.fromEntries(builder.columns.map((c, i) => [c.name, row.codes?.[i]]));
    expect(byName).toMatchObject({ person_plan: "pro", person_first_name: null, person_seats: "5" });
    expect(builder.columns.find((c) => c.name === "person_plan")).toMatchObject({
      kind: "text",
      embedded: { origin: "contact", label: "person.plan" },
    });
  });

  test("without the field there are no contact attribute columns", () => {
    const builder = createAnalysisRowBuilder({
      survey: surveyWith([colors]),
      answers: "codes",
      fields: {},
      contactAttributeKeys: ["plan"],
    });
    expect(builder.columns.map((c) => c.name)).not.toContain("person_plan");
  });

  test("the language column names the default language by its code, not 'default'", () => {
    const { cells } = run([colors], [response({}, { language: "default" })]);
    expect(cells().language).toBe("en");
  });
});

describe("single select", () => {
  test("Arabic and English answers to the same option give the same code", () => {
    const { cells } = run(
      [colors],
      [response({ e1: "Red" }), response({ e1: "أحمر" }, { id: "r2", language: "ar" })]
    );
    const second = run([colors], [response({ e1: "أحمر" }, { language: "ar" })]).cells();
    expect(cells().q1).toBe("1");
    expect(second.q1).toBe("1");
  });

  test("a renamed option leaves the old answer unmapped: UNMAPPED cell, listed, never other", () => {
    const renamed = element({
      ...colors,
      choices: [choice("c1", "1", "Crimson"), choice("c2", "2", "Blue")],
    });
    const { cells, reports } = run([renamed], [response({ e1: "Red" })]);
    expect(cells().q1).toBe("UNMAPPED:Red");
    expect(reports).toEqual([
      expect.objectContaining({
        column: "q1",
        value: "Red",
        reason: "no_match",
        responseId: "r1",
        language: "en",
      }),
    ]);
  });

  test("with an Other option a non-match is Other: its code plus a _text column", () => {
    const { names, cells, reports } = run([colorsWithOther], [response({ e1: "Purple" })]);
    expect(names).toEqual(expect.arrayContaining(["q1", "q1_text"]));
    expect(cells()).toMatchObject({ q1: "98", q1_text: "Purple" });
    expect(reports).toHaveLength(0);
  });

  test("without an Other option there is no _text column and a non-match is unmapped", () => {
    const { names, cells } = run([colors], [response({ e1: "Purple" })]);
    expect(names).not.toContain("q1_text");
    expect(cells().q1).toBe("UNMAPPED:Purple");
  });

  test("a text matching two options is unmapped as ambiguous", () => {
    const twins = element({
      ...colors,
      choices: [choice("a", "1", "Yes"), choice("b", "2", "Yes"), choice("c", "3", "No")],
    });
    const { cells, reports } = run([twins], [response({ e1: "Yes" })]);
    expect(cells().q1).toBe("UNMAPPED:Yes");
    expect(reports[0]).toMatchObject({ reason: "ambiguous" });
  });

  test("an unanswered question is blank", () => {
    expect(run([colors], [response({})]).cells().q1).toBeNull();
    expect(run([colors], [response({ e1: "" })]).cells().q1).toBeNull();
  });

  test("the text view keeps what the respondent saw where the code view holds a code", () => {
    const { rows, names } = run([colors], [response({ e1: "أحمر" }, { language: "ar" })], {
      answers: "both",
    });
    const index = names.indexOf("q1");
    expect(rows[0].codes?.[index]).toBe("1");
    expect(rows[0].labels?.[index]).toBe("أحمر");
  });

  test("answers 'text' builds only labels, 'codes' only codes", () => {
    expect(run([colors], [response({})], { answers: "text" }).rows[0].codes).toBeNull();
    expect(run([colors], [response({})], { answers: "codes" }).rows[0].labels).toBeNull();
  });

  test("an option added after launch carries a code through fillMissingCodes", () => {
    const uncoded = element({
      id: "e1",
      type: "multipleChoiceSingle",
      choices: [
        { id: "a", label: i18n("A") },
        { id: "b", label: i18n("B") },
      ],
    });
    const { cells, names } = run([uncoded], [response({ e1: "B" })]);
    expect(names).toContain("q1");
    expect(cells().q1).toBe("2");
  });
});

describe("multi select", () => {
  const hobbies = element({
    id: "e2",
    code: "q2",
    type: "multipleChoiceMulti",
    choices: [
      choice("h1", "1", "Reading", "القراءة"),
      choice("h2", "2", "Chess", "الشطرنج"),
      choice("h3", "3", "Golf", "الغولف"),
      choice("other", "98", "Other", "آخر"),
    ],
  });

  test("one column per option: 1 chosen, 0 answered without it, blank unanswered", () => {
    const { names, cells } = run(
      [hobbies],
      [response({ e2: ["Reading", "Golf"] }), response({}, { id: "r2" })]
    );
    expect(names).toEqual(expect.arrayContaining(["q2_1", "q2_2", "q2_3", "q2_98", "q2_98_text"]));
    expect(cells(0)).toMatchObject({ q2_1: 1, q2_2: 0, q2_3: 1, q2_98: 0, q2_98_text: null });
    expect(cells(1)).toMatchObject({ q2_1: null, q2_2: null, q2_3: null, q2_98: null });
  });

  test("an empty array is unanswered", () => {
    expect(run([hobbies], [response({ e2: [] })]).cells()).toMatchObject({ q2_1: null, q2_2: null });
  });

  test("matches across languages", () => {
    const { cells } = run([hobbies], [response({ e2: ["الشطرنج"] }, { language: "ar" })]);
    expect(cells()).toMatchObject({ q2_1: 0, q2_2: 1, q2_3: 0 });
  });

  test("Other text goes in q2_<code>_text; the sentinel without text still ticks Other", () => {
    const withText = run([hobbies], [response({ e2: ["Reading", "", "Painting"] })]).cells();
    expect(withText).toMatchObject({ q2_1: 1, q2_98: 1, q2_98_text: "Painting" });
    const sentinelOnly = run([hobbies], [response({ e2: [""] })]).cells();
    expect(sentinelOnly).toMatchObject({ q2_98: 1, q2_98_text: null, q2_1: 0 });
  });

  test("with no Other option an unmatched selection has no cell: only the unmapped list records it", () => {
    const noOther = element({
      ...hobbies,
      choices: (hobbies as unknown as { choices: { id: string }[] }).choices.slice(0, 3),
    });
    const { cells, reports, names } = run([noOther], [response({ e2: ["Reading", "Painting"] })]);
    expect(names.some((n) => n.startsWith("q2_98"))).toBe(false);
    expect(cells()).toMatchObject({ q2_1: 1, q2_2: 0, q2_3: 0 });
    expect(Object.values(cells())).not.toContain("UNMAPPED:Painting");
    expect(reports).toEqual([
      expect.objectContaining({ column: "q2", value: "Painting", reason: "no_match" }),
    ]);
  });
});

describe("multi select as one cell", () => {
  const hobbies = element({
    id: "e2",
    code: "q2",
    type: "multipleChoiceMulti",
    choices: [
      choice("h1", "1", "Reading", "القراءة"),
      choice("h2", "2", "Chess", "الشطرنج"),
      choice("h3", "3", "Golf", "الغولف"),
      choice("other", "98", "Other", "آخر"),
    ],
  });
  const asCell = { multiSelect: "cell" } as const;

  test("one cell with the chosen codes in option order, whatever order they were ticked in", () => {
    const { names, cells } = run(
      [hobbies],
      [response({ e2: ["Golf", "Reading"] }), response({}, { id: "r2" })],
      asCell
    );
    expect(names).toEqual(expect.arrayContaining(["q2", "q2_98_text"]));
    expect(names).not.toContain("q2_1");
    expect(cellLayoutColumn(hobbies, "q2")).toMatchObject({ kind: "codes" });
    expect(cells(0)).toMatchObject({ q2: "1; 3", q2_98_text: null });
    expect(cells(1)).toMatchObject({ q2: null, q2_98_text: null });
  });

  test("labels are the answers as given; Other is its text, which also fills its own column", () => {
    const { rows, names } = run(
      [hobbies],
      [response({ e2: ["الشطرنج", "", "Painting"] }, { language: "ar" })],
      { ...asCell, answers: "both" }
    );
    const at = (cells: unknown[] | null, name: string) => cells?.[names.indexOf(name)];
    expect(at(rows[0].codes, "q2")).toBe("2; 98");
    expect(at(rows[0].labels, "q2")).toBe("الشطرنج; Painting");
    expect(at(rows[0].codes, "q2_98_text")).toBe("Painting");
  });

  test("a selection that matches no option stays out of the cell and is listed", () => {
    const noOther = element({
      ...hobbies,
      choices: (hobbies as unknown as { choices: { id: string }[] }).choices.slice(0, 3),
    });
    const { cells, reports } = run([noOther], [response({ e2: ["Chess", "Painting"] })], asCell);
    expect(cells()).toMatchObject({ q2: "2" });
    expect(reports).toEqual([
      expect.objectContaining({ column: "q2", value: "Painting", reason: "no_match" }),
    ]);
  });

  test("a picture selection with several picks is one cell too; ranking keeps a column per option", () => {
    const pictures = element({
      id: "e9",
      code: "q9",
      type: "pictureSelection",
      allowMulti: true,
      choices: [
        { id: "p1", code: "1", imageUrl: "a.png" },
        { id: "p2", code: "2", imageUrl: "b.png" },
      ],
    });
    const ranking = element({ ...hobbies, id: "e3", code: "q3", type: "ranking" });
    const { names, cells, reports } = run(
      [pictures, ranking],
      [response({ e9: ["p2", "p1", "px"], e3: ["Chess"] })],
      asCell
    );
    expect(cells()).toMatchObject({ q9: "1; 2", q3_2: 1 });
    expect(names).not.toContain("q9_1");
    expect(reports).toEqual([expect.objectContaining({ column: "q9", value: "px", reason: "no_match" })]);
  });
});
