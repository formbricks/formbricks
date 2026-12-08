import { describe, expect, test } from "vitest";
import { applyEarlierLabels, withoutEarlierLabels } from "./earlier-labels";

type TestElement = Record<string, unknown> & { id: string; type: string };

const block = (...elements: TestElement[]) => ({ id: "b1", name: "b1", elements });

const single = (choices: unknown[]): TestElement => ({
  id: "q1",
  type: "multipleChoiceSingle",
  headline: { default: "How was it?" },
  required: true,
  choices,
});

const survey = (status: string, ...elements: TestElement[]) => ({ status, blocks: [block(...elements)] });

const choicesOf = (blocks: readonly unknown[]) =>
  (blocks[0] as { elements: { choices: Record<string, unknown>[] }[] }).elements[0].choices;

describe("applyEarlierLabels", () => {
  test("a changed text of a published option is kept as its earlier text in that language", () => {
    const stored = survey("inProgress", single([{ id: "c1", label: { default: "Good", de: "Gut" } }]));
    const next = [block(single([{ id: "c1", label: { default: "Good", de: "Sehr gut" } }]))];

    expect(choicesOf(applyEarlierLabels(stored, next))[0]).toEqual({
      id: "c1",
      label: { default: "Good", de: "Sehr gut" },
      earlierLabels: { de: ["Gut"] },
    });
  });

  test("a second rename appends, so answers from every period still match", () => {
    const stored = survey(
      "inProgress",
      single([{ id: "c1", label: { default: "Good", de: "Sehr gut" }, earlierLabels: { de: ["Gut"] } }])
    );
    const next = [block(single([{ id: "c1", label: { default: "Good", de: "Super" } }]))];

    expect(choicesOf(applyEarlierLabels(stored, next))[0].earlierLabels).toEqual({ de: ["Gut", "Sehr gut"] });
  });

  test("a text that differs only in its Unicode form is still kept, as answers are matched exactly", () => {
    const precomposed = "Caf\u00e9";
    const decomposed = "Cafe\u0301";
    const stored = survey("inProgress", single([{ id: "c1", label: { default: precomposed } }]));
    const next = [block(single([{ id: "c1", label: { default: decomposed } }]))];

    expect(choicesOf(applyEarlierLabels(stored, next))[0].earlierLabels).toEqual({ default: [precomposed] });
  });

  test("the stored list is carried over when the client leaves the field out", () => {
    const stored = survey(
      "inProgress",
      single([{ id: "c1", label: { default: "Good", de: "Sehr gut" }, earlierLabels: { de: ["Gut"] } }])
    );
    const next = [block(single([{ id: "c1", label: { default: "Good", de: "Sehr gut" } }]))];

    expect(choicesOf(applyEarlierLabels(stored, next))[0].earlierLabels).toEqual({ de: ["Gut"] });
  });

  test("what the client sends is ignored, on a stored option and on a new one", () => {
    const stored = survey("inProgress", single([{ id: "c1", label: { default: "Good" } }]));
    const next = [
      block(
        single([
          { id: "c1", label: { default: "Good" }, earlierLabels: { default: ["Invented"] } },
          { id: "c2", label: { default: "Bad" }, earlierLabels: { default: ["Invented"] } },
        ])
      ),
    ];

    expect(choicesOf(applyEarlierLabels(stored, next))).toEqual([
      { id: "c1", label: { default: "Good" } },
      { id: "c2", label: { default: "Bad" } },
    ]);
  });

  test("a draft records nothing, but keeps what an earlier publish recorded", () => {
    const stored = survey(
      "draft",
      single([{ id: "c1", label: { default: "Fine" }, earlierLabels: { default: ["Okay"] } }])
    );
    const next = [block(single([{ id: "c1", label: { default: "Good" } }]))];

    expect(choicesOf(applyEarlierLabels(stored, next))[0].earlierLabels).toEqual({ default: ["Okay"] });
  });

  test("renaming back to an earlier text takes it off the list", () => {
    const stored = survey(
      "inProgress",
      single([{ id: "c1", label: { default: "Sehr gut" }, earlierLabels: { default: ["Gut"] } }])
    );
    const next = [block(single([{ id: "c1", label: { default: "Gut" } }]))];

    expect(choicesOf(applyEarlierLabels(stored, next))[0].earlierLabels).toEqual({ default: ["Sehr gut"] });
  });

  test("filling in an empty translation records nothing", () => {
    const stored = survey("inProgress", single([{ id: "c1", label: { default: "Good", de: "" } }]));
    const next = [block(single([{ id: "c1", label: { default: "Good", de: "Gut" } }]))];

    expect(choicesOf(applyEarlierLabels(stored, next))[0]).not.toHaveProperty("earlierLabels");
  });

  test("matrix rows and columns keep theirs per list, even when a row and a column share an id", () => {
    const matrix = (rows: unknown[], columns: unknown[]): TestElement => ({
      id: "m1",
      type: "matrix",
      headline: { default: "Rate" },
      required: true,
      rows,
      columns,
    });
    const stored = survey(
      "inProgress",
      matrix([{ id: "x", label: { default: "Price" } }], [{ id: "x", label: { default: "Fair" } }])
    );
    const next = [
      block(matrix([{ id: "x", label: { default: "Cost" } }], [{ id: "x", label: { default: "Fair" } }])),
    ];

    const element = (applyEarlierLabels(stored, next)[0] as { elements: Record<string, unknown>[] })
      .elements[0] as { rows: Record<string, unknown>[]; columns: Record<string, unknown>[] };
    expect(element.rows[0].earlierLabels).toEqual({ default: ["Price"] });
    expect(element.columns[0]).not.toHaveProperty("earlierLabels");
  });

  test("a new survey or a copy starts without earlier texts, whatever it was given", () => {
    const blocks = [
      block(
        single([
          { id: "a", label: { default: "Apple" }, earlierLabels: { default: ["Pear"] } },
          { id: "b", label: { default: "Banana" } },
        ])
      ),
    ];

    expect(choicesOf(withoutEarlierLabels(blocks))).toEqual([
      { id: "a", label: { default: "Apple" } },
      { id: "b", label: { default: "Banana" } },
    ]);
  });
});
