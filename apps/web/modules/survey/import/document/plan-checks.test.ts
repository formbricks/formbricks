import { answer, check, compound, entry, piece } from "./__mocks__/plan-checks-fixtures";
import { describe, expect, test } from "vitest";
import { buildGridModel } from "./model";
import { DocumentPlanContext, checkDocumentPlanResponses, orderedEntries } from "./plan-checks";

describe("checkDocumentPlanResponses", () => {
  test("keeps a standalone question when only its own chunk declares its language", () => {
    const context = new DocumentPlanContext(buildGridModel("csv", [["Your name?"], ["لماذا؟"]]));
    const first = answer(["R1"], [entry("R1", { headline: [piece("en", "A1")] })]);
    first.object.languages = ["en"];
    const second = answer(["R2"], [entry("R2", { headline: [piece("ar", "A2")] })]);
    second.object.languages = ["en", "ar"];

    const plan = checkDocumentPlanResponses(context, [first, second], { retry: false });

    expect(plan.entries.get("R2")?.headline).toEqual(new Map([["en-US", "لماذا؟"]]));
    expect(context.languages?.codes).toEqual(["en-US"]);
  });

  test("keeps a standalone question beside its ID with choices on the following rows", () => {
    const context = new DocumentPlanContext(
      buildGridModel("csv", [
        ["ID", "Question"],
        ["Q1", "Einverstanden?"],
        ["", "Ja"],
        ["", "Nein"],
      ])
    );
    const question = entry("R2", {
      kind: "multipleChoiceSingle",
      idCell: "A2",
      headline: [piece("de", "B2")],
      options: ["B3", "B4"].map((cell) => ({ code: null, isOther: false, texts: [piece("de", cell)] })),
    });

    const plan = checkDocumentPlanResponses(context, [answer(["R2"], [question])], { retry: false });

    const planned = plan.entries.get("R2");
    expect(planned?.headline).toEqual(new Map([["en-US", "Einverstanden?"]]));
    expect(planned?.options.map((option) => option.text.get("en-US"))).toEqual(["Ja", "Nein"]);
  });

  test("refuses a lone translation in a second column even if every row has just one filled cell", () => {
    const context = new DocumentPlanContext(
      buildGridModel("csv", [
        ["Why?", ""],
        ["", "Warum?"],
      ])
    );
    const question = entry("R2", { headline: [piece("de", "B2")] });

    const plan = checkDocumentPlanResponses(context, [answer(["R2"], [question])], { retry: false });

    expect(plan.failures.get("R2")).toEqual(["missing_headline"]);
  });

  test("resolves a later chunk's bare language against the same regional code as its question", () => {
    const context = new DocumentPlanContext(buildGridModel("csv", [["Why? / Warum?"], ["Was noch?"]]));
    const first = answer(
      ["R1"],
      [entry("R1", { headline: [piece("en", "A1", "Why?"), piece("de-AT", "A1", "Warum?")] })]
    );
    first.object.languages = ["en", "de-AT"];
    const second = answer(["R2"], [entry("R2", { headline: [piece("de", "A2")] })]);

    const plan = checkDocumentPlanResponses(context, [first, second], { retry: false });

    expect(plan.entries.get("R2")?.headline).toEqual(new Map([["en-US", "Was noch?"]]));
  });

  test("splits a compound cell into the pieces it quotes, in each language, as the cells hold them", () => {
    const { plan } = check([answer(["R2", "R3"], [compound])]);

    const planned = plan.entries.get("R2");
    expect(plan.failures.size).toBe(0);
    expect(planned?.headline).toEqual(
      new Map([
        ["en-US", "Age group"],
        ["de-DE", "Altersgruppe"],
      ])
    );
    expect(planned?.options.map((option) => option.text.get("de-DE"))).toEqual(["18-24", "25-34"]);
  });

  test("refuses a piece that is not in its cell, and on the retry makes the whole cell the headline", () => {
    const rewritten = entry("R2", {
      ...compound,
      headline: [piece("en", "B2", "Your age group"), piece("de", "C2", "Altersgruppe")],
    });

    expect(check([answer(["R2"], [rewritten])]).plan.failures.get("R2")).toEqual(["not_verbatim"]);

    const retried = check([answer(["R2"], [rewritten])], true).plan.entries.get("R2");
    expect(retried).toMatchObject({ kind: "openText", unsplitCell: "B2", options: [] });
    expect(retried?.headline.get("en-US")).toBe("Age group / Choices: 18-24; 25-34");
  });

  test("on the retry, takes the whole cell only from the entry's own lines, and claims no other", () => {
    // B3 doesn't hold its piece word for word; C2 is on an earlier line, another entry's.
    const stray = entry("R3", {
      headline: [piece("en", "B3", "Anything else, really?"), piece("de", "C2", "Altersgruppe")],
    });

    const retried = check([answer(["R3"], [stray])], true).plan.entries.get("R3");

    expect(retried).toMatchObject({ unsplitCell: "B3" });
    expect(retried?.headline.get("en-US")).toBe("Anything else?");
    expect(retried?.headline.has("de-DE")).toBe(false);
    expect([...(retried?.cells ?? [])]).toEqual(["B3"]);
  });

  test("takes a question's ID only from its own lines, never from a line before it starts", () => {
    const idFrom = (idCell: string) =>
      check([answer(["R3"], [entry("R3", { headline: [piece("en", "B3")], idCell })])]).plan.entries.get("R3")
        ?.label;

    expect(idFrom("A3")).toBe("Q2");
    // A2 is Q1's ID, on the line before: taken, it would route Q1's rules to this question.
    expect(idFrom("A2")).toBeNull();
  });

  test("refuses a piece naming a cell before the line its entry starts on", () => {
    const reaching = entry("R3", { headline: [piece("en", "B2"), piece("de", "C3")] });

    expect(check([answer(["R3"], [reaching])]).plan.failures.get("R3")).toEqual(["foreign_cell"]);
  });

  test("refuses a language the plan did not declare, and a kind off the allowlist", () => {
    const french = entry("R3", { headline: [piece("en", "B3"), piece("fr", "C3")] });
    const picture = entry("R2", { kind: "pictureSelection" });

    const { plan } = check([answer(["R2", "R3"], [picture, french])]);

    expect(plan.failures.get("R3")).toEqual(["unknown_language"]);
    expect(plan.failures.get("R2")).toEqual(["type_not_allowed"]);
  });

  test("ignores an entry starting on a line its call was not asked about", () => {
    const { plan } = check([answer(["R3"], [compound, entry("R3")])]);

    expect([...plan.entries.keys()]).toEqual(["R3"]);
    expect(plan.failures.size).toBe(0);
  });

  test("keeps the earlier entry when two claim one cell", () => {
    const claiming = entry("R2", { headline: [piece("en", "B3"), piece("de", "C3")] });
    const { context, plan } = check([answer(["R2"], [claiming]), answer(["R3"], [entry("R3")])]);

    const { entries, overlapping } = orderedEntries(context, plan);
    expect(entries.map((planned) => planned.ref)).toEqual(["R2"]);
    expect(overlapping).toEqual(["R3"]);
  });

  test("settles the file's languages from the answer about its first lines, whichever came back first", () => {
    const late = {
      ...answer(["R3"], [entry("R3")]),
      object: { ...answer([], []).object, defaultLanguage: "de" },
    };

    const { context } = check([late, answer(["R2"], [compound])]);

    expect(context.languages?.defaultLanguage).toBe("en-US");
  });
});

describe("checkDocumentPlanResponses: an entry's shape", () => {
  const opt = (cell: string, text: string | null, extra: Record<string, unknown> = {}) => ({
    code: null,
    isOther: false,
    texts: [piece("en", cell, text)],
    ...extra,
  });
  const choices = [opt("B2", "18-24"), opt("B2", "25-34")];
  const failuresOf = (fields: Record<string, unknown>) =>
    check([answer(["R2"], [entry("R2", fields)])]).plan.failures.get("R2");

  test.each([
    ["options on an open question", { options: choices }, ["role_not_for_type"]],
    [
      "columns on a choice",
      { kind: "multipleChoiceSingle", options: choices, columns: choices },
      ["role_not_for_type"],
    ],
    [
      "scale labels on a choice",
      { kind: "multipleChoiceSingle", options: choices, lowerLabel: [piece("en", "B2", "18-24")] },
      ["role_not_for_type"],
    ],
    [
      "an 'Other' in a ranking",
      { kind: "ranking", options: [opt("B2", "18-24", { isOther: true }), opt("B2", "25-34")] },
      ["role_not_for_type"],
    ],
    ["one choice", { kind: "multipleChoiceMulti", options: choices.slice(0, 1) }, ["too_few_options"]],
    [
      "a matrix of one column",
      { kind: "matrix", options: choices.slice(0, 1), columns: choices.slice(0, 1) },
      ["too_few_options"],
    ],
    [
      "a ranking of 26 items",
      { kind: "ranking", options: Array.from({ length: 26 }, () => opt("B2", "18-24")) },
      ["too_many_options"],
    ],
    ["an address with no fields", { kind: "address" }, ["too_few_options"]],
    ["a form with no fields", { kind: "formFields" }, ["too_few_options"]],
    [
      "a form with an Other option",
      { kind: "formFields", options: [opt("B2", "18-24", { isOther: true })] },
      ["role_not_for_type"],
    ],
    ["a rating on 8 points", { kind: "rating", range: 8 }, ["invalid_range"]],
    ["a CSAT on 7 points", { kind: "csat", range: "7" }, ["invalid_range"]],
    ["a headline only in German", { headline: [piece("de", "C2")] }, ["missing_headline"]],
    ["two English headlines", { headline: [piece("en", "B2"), piece("en", "B2")] }, ["duplicate_language"]],
    ["a cell that is not in the file", { headline: [piece("en", "Z9")] }, ["foreign_cell"]],
    [
      "an option with no English text",
      {
        kind: "multipleChoiceSingle",
        options: [opt("B2", "18-24"), { code: null, isOther: false, texts: [piece("de", "C2", "25-34")] }],
      },
      ["missing_headline"],
    ],
  ])("refuses %s", (_name, fields, reasons) => {
    expect(failuresOf(fields)).toEqual(reasons);
  });

  test.each([
    ["a rating on 10 points", { kind: "rating", range: "10" }, 10],
    ["a CES on 7 points", { kind: "ces", range: "7" }, 7],
    ["a CES whose points the file does not give", { kind: "ces", range: null }, 5],
    ["an open question", {}, null],
  ])("keeps the range of %s", (_name, fields, range) => {
    const { plan } = check([answer(["R2"], [entry("R2", fields)])]);

    expect(plan.entries.get("R2")?.range).toBe(range);
  });

  test.each([
    ["an address with an option naming no field", "address", [null]],
    ["a contact form naming an address field", "contactInfo", ["city"]],
    ["a contact form naming one field twice", "contactInfo", ["email", "email"]],
  ] as const)("keeps %s as a Form fields question", (_name, kind, fields) => {
    const texts = ["18-24", "25-34"];
    const { plan } = check([
      answer(
        ["R2"],
        [entry("R2", { kind, options: fields.map((field, index) => opt("B2", texts[index], { field })) })]
      ),
    ]);

    expect(plan.failures.size).toBe(0);
    expect(plan.entries.get("R2")?.kind).toBe("formFields");
    expect(plan.entries.get("R2")?.options).toHaveLength(fields.length);
  });

  test("keeps an address form's fields, each option naming the field it is", () => {
    const { plan } = check([
      answer(
        ["R2"],
        [
          entry("R2", {
            kind: "address",
            options: [opt("B2", "18-24", { field: "city" }), opt("B2", "25-34", { field: "zip" })],
          }),
        ]
      ),
    ]);

    expect(plan.failures.size).toBe(0);
    expect(plan.entries.get("R2")?.options.map((option) => [option.field, option.text.get("en-US")])).toEqual(
      [
        ["city", "18-24"],
        ["zip", "25-34"],
      ]
    );
  });

  test("keeps an option's code only when its cell holds it", () => {
    const model = buildGridModel("xlsx", [
      ["ID", "English"],
      ["Q1", "Visit? 1 = Yes; 2 = No"],
    ]);
    const context = new DocumentPlanContext(model);
    const plan = checkDocumentPlanResponses(
      context,
      [
        {
          refs: new Set(["R2"]),
          object: {
            defaultLanguage: "en",
            languages: ["en"],
            titleCell: null,
            skipped: [],
            questions: [
              entry("R2", {
                kind: "multipleChoiceSingle",
                headline: [piece("en", "B2", "Visit?")],
                options: [
                  { code: " 1 ", isOther: false, texts: [piece("en", "B2", "Yes")] },
                  { code: "7", isOther: false, texts: [piece("en", "B2", "No")] },
                ],
              }),
            ],
          },
        },
      ],
      { retry: false }
    );

    expect(plan.entries.get("R2")?.options.map((option) => option.code)).toEqual(["1", null]);
  });

  test("a welcome or closing text is never required and carries no routing", () => {
    const rules = [{ kind: "showIf", question: "Q1", operator: "isSubmitted", values: [], target: null }];
    const { plan } = check([answer(["R2"], [entry("R2", { kind: "welcome", required: true, rules })])]);

    expect(plan.entries.get("R2")).toMatchObject({ kind: "welcome", required: false, rules: [] });
  });

  test("reads the ID and section cells of the entry's lines, one note per rule, empty ones kept", () => {
    const { plan } = check([
      answer(
        ["R2"],
        [
          entry("R2", {
            idCell: "A2",
            sectionCell: "Z1",
            logicNotes: ["  Ask   if\nQ1 is yes. ", "   "],
          }),
        ]
      ),
    ]);

    expect(plan.entries.get("R2")).toMatchObject({
      label: "Q1",
      section: null,
      // The report reads a rule's note by the rule's index, so an empty one cannot be dropped.
      notes: ["Ask if Q1 is yes.", ""],
    });
  });

  test("on the retry, a piece of a welcome text not in its cell keeps the welcome, its whole cell the headline", () => {
    const welcome = entry("R2", {
      kind: "welcome",
      headline: [piece("en", "B2", "Hello there"), piece("de", "C2")],
    });

    const retried = check([answer(["R2"], [welcome])], true).plan.entries.get("R2");

    expect(retried).toMatchObject({ kind: "welcome", unsplitCell: "B2" });
  });

  test("on the retry, an entry whose default language has no usable piece still fails", () => {
    const lost = entry("R2", { headline: [piece("de", "C2", "Nicht da")] });

    expect(check([answer(["R2"], [lost])], true).plan.failures.get("R2")).toEqual([
      "not_verbatim",
      "missing_headline",
    ]);
  });
});
