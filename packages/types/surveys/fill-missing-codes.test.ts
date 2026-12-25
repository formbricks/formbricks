import { describe, expect, test } from "vitest";
import { carryOverCodes, fillMissingCodes } from "./fill-missing-codes";
import { measureMapSetWork } from "./test-fixtures/measure-map-set-work";

type El = Record<string, unknown> & { id: string; type: string };
const block = (id: string, ...elements: El[]) => ({ id, name: id, elements });
const open = (id: string, extra: Record<string, unknown> = {}): El => ({ id, type: "openText", ...extra });
const choice = (id: string, code?: string) => ({ id, label: { default: id }, ...(code ? { code } : {}) });
const single = (
  id: string,
  choices: ReturnType<typeof choice>[],
  extra: Record<string, unknown> = {}
): El => ({
  id,
  type: "multipleChoiceSingle",
  choices,
  ...extra,
});

const codesOf = (blocks: ReturnType<typeof block>[]) => blocks.flatMap((b) => b.elements.map((e) => e.code));
const optionCodes = (element: El, key = "choices") =>
  (element[key] as { code?: string }[]).map((option) => option.code);

describe("fillMissingCodes: question codes", () => {
  test("codes an uncoded survey q1..qn in document order across blocks", () => {
    const result = fillMissingCodes([block("b1", open("a"), open("b")), block("b2", open("c"))], []);
    expect(codesOf(result)).toEqual(["q1", "q2", "q3"]);
  });

  test("keeps an existing code and never renumbers around it", () => {
    const result = fillMissingCodes(
      [block("b1", open("a", { code: "age" }), open("b", { code: "q7" }), open("c"))],
      []
    );
    expect(codesOf(result)).toEqual(["age", "q7", "q8"]);
  });

  test("a gap is not filled: the highest q number plus one wins", () => {
    const result = fillMissingCodes(
      [block("b1", open("a", { code: "q1" }), open("b"), open("c", { code: "q4" }))],
      []
    );
    expect(codesOf(result)).toEqual(["q1", "q5", "q4"]);
  });

  test("a saved maximum survives deletion and the next reserved name is skipped", () => {
    const result = fillMissingCodes(
      [block("b1", open("a", { code: "q1" }), open("b", { code: "q2" }), open("new"))],
      ["Q6"],
      { status: "paused", highestQuestionNumber: 5 }
    );
    expect(codesOf(result)).toEqual(["q1", "q2", "q7"]);
  });

  test("is not fooled by upper case or a longer code that starts with q and a number", () => {
    const result = fillMissingCodes(
      [block("b1", open("a", { code: "q12" }), open("b", { code: "q9x" }), open("c"))],
      []
    );
    expect(codesOf(result)).toEqual(["q12", "q9x", "q13"]);
  });

  test("skips an Embedded Data name, ignoring case", () => {
    const result = fillMissingCodes([block("b1", open("a"), open("b"))], ["Q1", "q3"]);
    expect(codesOf(result)).toEqual(["q2", "q4"]);
  });

  test("skips another question's Question ID, ignoring case, but not its own", () => {
    const result = fillMissingCodes([block("b1", open("zzz"), open("Q1"))], []);
    expect(codesOf(result)).toEqual(["q2", "q3"]);
    const own = fillMissingCodes([block("b1", open("q1"), open("q2"))], []);
    expect(codesOf(own)).toEqual(["q1", "q2"]);
  });

  test("gives a CTA no code", () => {
    const result = fillMissingCodes([block("b1", { id: "intro", type: "cta" }, open("a"))], []);
    expect(result[0].elements[0]).not.toHaveProperty("code");
    expect(result[0].elements[1].code).toBe("q1");
  });

  test("does not mutate its input and returns the same blocks when nothing is missing", () => {
    const input = [block("b1", open("a"))];
    const snapshot = structuredClone(input);
    const filled = fillMissingCodes(input, []);
    expect(input).toEqual(snapshot);
    expect(fillMissingCodes(filled, [])).toBe(filled);
  });

  test("a duplicate (no code on the element, answer codes kept) gets the next unused q<n>", () => {
    const original = single("a", [choice("x", "1"), choice("y", "2")], { code: "q1" });
    const copy: El = { ...structuredClone(original), id: "a2" };
    delete copy.code;
    const result = fillMissingCodes([block("b1", original, copy)], []);
    expect(result[0].elements[1].code).toBe("q2");
    expect(optionCodes(result[0].elements[1])).toEqual(["1", "2"]);
  });
});

describe("fillMissingCodes: answer codes", () => {
  test("codes options 1..n in order", () => {
    const result = fillMissingCodes([block("b1", single("a", [choice("x"), choice("y"), choice("z")]))], []);
    expect(optionCodes(result[0].elements[0])).toEqual(["1", "2", "3"]);
  });

  test("other and none take the next free code", () => {
    const result = fillMissingCodes(
      [block("b1", single("a", [choice("x"), choice("y"), choice("other"), choice("none")]))],
      []
    );
    expect(optionCodes(result[0].elements[0])).toEqual(["1", "2", "3", "4"]);
  });

  test("a new option after existing codes takes the next number, never a renumber", () => {
    const result = fillMissingCodes(
      [block("b1", single("a", [choice("x", "1"), choice("y", "3"), choice("n")]))],
      []
    );
    expect(optionCodes(result[0].elements[0])).toEqual(["1", "3", "4"]);
  });

  test("skips a number a custom code already took in the same question", () => {
    const result = fillMissingCodes([block("b1", single("a", [choice("x", "2"), choice("y")]))], []);
    expect(optionCodes(result[0].elements[0])).toEqual(["2", "3"]);
  });

  test("skips a number whose export column is another question's code or an Embedded Data name", () => {
    const multi = (id: string, code: string, choices: ReturnType<typeof choice>[]): El => ({
      id,
      code,
      type: "multipleChoiceMulti",
      choices,
    });
    const result = fillMissingCodes(
      [block("b1", multi("a", "q2", [choice("x", "1"), choice("y")]), open("b", { code: "Q2_2" }))],
      ["q2_3"]
    );
    // q2_2 is question b's code and q2_3 an Embedded Data name, ignoring case: option y takes 4.
    expect(optionCodes(result[0].elements[0])).toEqual(["1", "4"]);
    // A single select names no column after its options, so its codes stay 1..n.
    const plain = fillMissingCodes(
      [block("b1", single("a", [choice("x")], { code: "q2" }), open("b", { code: "q2_1" }))],
      []
    );
    expect(optionCodes(plain[0].elements[0])).toEqual(["1"]);
  });

  test("codes ranking and picture selection choices", () => {
    const result = fillMissingCodes(
      [
        block(
          "b1",
          { id: "r", type: "ranking", choices: [choice("x"), choice("y")] },
          {
            id: "p",
            type: "pictureSelection",
            choices: [
              { id: "i1", imageUrl: "u" },
              { id: "i2", imageUrl: "v" },
            ],
          }
        ),
      ],
      []
    );
    expect(optionCodes(result[0].elements[0])).toEqual(["1", "2"]);
    expect(optionCodes(result[0].elements[1])).toEqual(["1", "2"]);
  });

  test("codes matrix rows and columns separately", () => {
    const result = fillMissingCodes(
      [
        block("b1", {
          id: "m",
          type: "matrix",
          rows: [choice("r1"), choice("r2")],
          columns: [choice("c1"), choice("c2"), choice("c3")],
        }),
      ],
      []
    );
    expect(optionCodes(result[0].elements[0], "rows")).toEqual(["1", "2"]);
    expect(optionCodes(result[0].elements[0], "columns")).toEqual(["1", "2", "3"]);
  });

  test.each(["nps", "rating", "csat", "ces"])("%s gets a question code and no answer codes", (type) => {
    const result = fillMissingCodes([block("b1", { id: "s", type })], []);
    expect(result[0].elements[0]).toEqual({ id: "s", type, code: "q1" });
  });
});

describe("fillMissingCodes: numbers too large to count from", () => {
  // Past 2^53, n + 1 is n again: before the fix these never returned, so a regression hangs the run.
  test("an answer code past 2^53 stays as it is and does not move the counter", () => {
    const result = fillMissingCodes(
      [block("b1", single("a", [choice("x", "99999999999999999"), choice("y"), choice("z")]))],
      []
    );
    expect(optionCodes(result[0].elements[0])).toEqual(["99999999999999999", "1", "2"]);
  });

  test("the counter follows a code of a billion, and stops following one beyond it", () => {
    const at = fillMissingCodes(
      [block("b1", single("a", [choice("x", "1000000000"), choice("y"), choice("z")]))],
      []
    );
    expect(optionCodes(at[0].elements[0])).toEqual(["1000000000", "1000000001", "1000000002"]);
    const beyond = fillMissingCodes(
      [block("b1", single("a", [choice("x", "1000000001"), choice("y"), choice("z")]))],
      []
    );
    expect(optionCodes(beyond[0].elements[0])).toEqual(["1000000001", "1", "2"]);
  });

  test("a question code past 2^53 stays as it is and the next questions start from q1", () => {
    const result = fillMissingCodes(
      [block("b1", open("a", { code: "q99999999999999999" }), open("b"), open("c"))],
      []
    );
    expect(codesOf(result)).toEqual(["q99999999999999999", "q1", "q2"]);
  });

  test("a huge question number never prints in exponent form", () => {
    const result = fillMissingCodes([block("b1", open("a", { code: `q1${"0".repeat(29)}` }), open("b"))], []);
    expect(codesOf(result)).toEqual([`q1${"0".repeat(29)}`, "q1"]);
  });
});

describe("fillMissingCodes: codes synced from outside the copy group", () => {
  test("a new option does not reuse a code the question took from a source outside its group", () => {
    // S cannot hold copies, so it joins no copy group, but its code for "a" still reaches E.
    const blocks = [
      {
        id: "b1",
        elements: [
          { id: "T", type: "multipleChoiceMulti", choices: [{ id: "a", code: "1" }] },
          { id: "S", type: "openText", optionsCopiedFrom: "T", choices: [{ id: "a" }] },
          {
            id: "E",
            type: "multipleChoiceSingle",
            optionsCopiedFrom: "S",
            choices: [{ id: "a" }, { id: "x" }],
          },
        ],
      },
    ];

    const [filled] = fillMissingCodes(blocks, []);

    expect(optionCodes(filled.elements[2] as El)).toEqual(["1", "2"]);
  });
});

describe("fillMissingCodes: linear-time guards (ENG-7864)", () => {
  const blocksOf = (elements: El[]) => {
    const blocks = [];
    for (let index = 0; index < elements.length; index += 10_000) {
      blocks.push({ id: `b${String(index)}`, elements: elements.slice(index, index + 10_000) });
    }
    return blocks;
  };
  const allElements = (blocks: ReturnType<typeof blocksOf>) => blocks.flatMap((current) => current.elements);

  test("fills a long ordered chain of uniquely coded choices in linear time", () => {
    const count = 1_000;
    const elements = Array.from({ length: count }, (_, index) => ({
      id: `q${String(index)}`,
      type: "multipleChoiceSingle",
      ...(index === 0 ? {} : { optionsCopiedFrom: `q${String(index - 1)}` }),
      choices: [{ id: "a", code: String(index + 1) }],
    }));
    const blocks = blocksOf(elements);

    const { result: filled, work } = measureMapSetWork(() => fillMissingCodes(blocks, []));
    const filledElements = allElements(filled);

    expect(work).toBeLessThan(count * 200);
    expect(optionCodes(filledElements[0])).toEqual(["1"]);
    expect(optionCodes(filledElements[filledElements.length - 1])).toEqual(["1"]);
  });

  test("fills many questions copying one large source in linear time", () => {
    const sourceChoices = 300;
    const targets = 300;
    const elements: El[] = [
      {
        id: "source",
        type: "multipleChoiceSingle",
        choices: Array.from({ length: sourceChoices }, (_, index) => ({
          id: `o${String(index)}`,
          code: String(index + 1),
        })),
      },
      ...Array.from({ length: targets }, (_, index) => ({
        id: `t${String(index)}`,
        type: "multipleChoiceSingle",
        optionsCopiedFrom: "source",
        choices: [],
      })),
    ];
    const blocks = blocksOf(elements);

    const { result: filled, work } = measureMapSetWork(() => fillMissingCodes(blocks, []));
    const filledElements = allElements(filled);

    expect(work).toBeLessThan((sourceChoices + targets) * 100);
    expect(filledElements[0].code).toBe("q1");
    expect(filledElements[filledElements.length - 1].code).toBe(`q${String(targets + 1)}`);
  });

  test("fills uncoded fixed options after a long shared code list in linear time", () => {
    const targets = 1_000;
    const sourceChoices = 1_000;
    const elements: El[] = Array.from({ length: targets }, (_, index) => ({
      id: `q${String(index)}`,
      type: "multipleChoiceSingle",
      optionsCopiedFrom: `q${String(index + 1)}`,
      choices: [{ id: `x${String(index)}` }],
    }));
    elements.push({
      id: `q${String(targets)}`,
      type: "multipleChoiceSingle",
      choices: Array.from({ length: sourceChoices }, (_, index) => ({
        id: `o${String(index)}`,
        code: String(index + 1),
      })),
    });
    const blocks = blocksOf(elements);

    const { result: filled, work } = measureMapSetWork(() => fillMissingCodes(blocks, []));
    const filledElements = allElements(filled);

    expect(work).toBeLessThan((targets + sourceChoices) * 150);
    expect(optionCodes(filledElements[0])).toEqual([String(sourceChoices + 1)]);
    expect(optionCodes(filledElements[targets - 1])).toEqual([String(targets + sourceChoices)]);
  });

  test("fills uncoded options in linear time when many questions share a question code", () => {
    const count = 1_000;
    const elements: El[] = [
      ...Array.from({ length: count }, (_, index) => ({
        id: `bk${String(index)}`,
        type: "openText",
        code: `a_${String(index + 1)}`,
      })),
      ...Array.from({ length: count }, (_, index) => ({
        id: `d${String(index)}`,
        type: "multipleChoiceMulti",
        code: "a",
        choices: [{ id: `x${String(index)}` }],
      })),
    ];
    const blocks = blocksOf(elements);

    const { result: filled, work } = measureMapSetWork(() => fillMissingCodes(blocks, []));
    const filledElements = allElements(filled);

    expect(work).toBeLessThan(count * 150);
    expect(optionCodes(filledElements[count])).toEqual([String(count + 1)]);
    expect(optionCodes(filledElements[filledElements.length - 1])).toEqual([String(count + 1)]);
  });

  test("fills copy-group choices in linear time across groups sharing a question code", () => {
    const count = 1_000;
    const elements: El[] = [
      ...Array.from({ length: count }, (_, index) => ({
        id: `bk${String(index)}`,
        type: "openText",
        code: `q1_${String(index + 1)}`,
      })),
      ...Array.from({ length: count }, (_, index) => ({
        id: `s${String(index)}`,
        type: "openText",
      })),
      ...Array.from({ length: count }, (_, index) => ({
        id: `t${String(index)}`,
        type: "multipleChoiceMulti",
        code: "q1",
        optionsCopiedFrom: `s${String(index)}`,
        choices: [{ id: `x${String(index)}` }],
      })),
    ];
    const blocks = blocksOf(elements);

    const { result: filled, work } = measureMapSetWork(() => fillMissingCodes(blocks, []));
    const filledElements = allElements(filled);

    expect(work).toBeLessThan(count * 300);
    expect(optionCodes(filledElements[count * 2])).toEqual([String(count + 1)]);
    expect(optionCodes(filledElements[filledElements.length - 1])).toEqual([String(count + 1)]);
  });

  test("fills copy-group choices in linear time when used and rejected codes alternate", () => {
    const count = 500;
    const elements: El[] = [
      {
        id: "source",
        type: "multipleChoiceMulti",
        code: "qs",
        choices: Array.from({ length: count }, (_, index) => ({
          id: `o${String(index)}`,
          code: String((index + 1) * 2),
        })),
      },
      ...Array.from({ length: count }, (_, index) => ({
        id: `bk${String(index)}`,
        type: "openText",
        code: `q1_${String(index * 2 + 1)}`,
      })),
      ...Array.from({ length: count }, (_, index) => ({
        id: `t${String(index)}`,
        type: "multipleChoiceMulti",
        code: "q1",
        optionsCopiedFrom: "source",
        choices: [{ id: `x${String(index)}` }],
      })),
    ];
    const blocks = blocksOf(elements);

    const { result: filled, work } = measureMapSetWork(() => fillMissingCodes(blocks, []));
    const filledElements = allElements(filled);

    expect(work).toBeLessThan(count * 400);
    expect(optionCodes(filledElements[count + 1])).toEqual([String(count * 2 + 1)]);
    expect(optionCodes(filledElements[filledElements.length - 1])).toEqual([String(count * 3)]);
  });
});

describe("carryOverCodes", () => {
  test("copies stored codes onto a replaced element and its options by id", () => {
    const stored = [block("b1", single("a", [choice("x", "1"), choice("y", "2")], { code: "age" }))];
    const next = [block("b1", single("a", [choice("x"), choice("y"), choice("z")]))];
    const carried = carryOverCodes(stored, next);
    expect(carried[0].elements[0].code).toBe("age");
    expect(optionCodes(carried[0].elements[0])).toEqual(["1", "2", undefined]);
  });

  test("follows an element that moved to another block and keeps a code the caller sent", () => {
    const stored = [block("b1", open("a", { code: "q1" }), open("b", { code: "q2" }))];
    const next = [block("b2", open("b")), block("b1", open("a", { code: "mine" }))];
    const carried = carryOverCodes(stored, next);
    expect(carried[0].elements[0].code).toBe("q2");
    expect(carried[1].elements[0].code).toBe("mine");
  });

  test("leaves new elements alone", () => {
    const carried = carryOverCodes([block("b1", open("a", { code: "q1" }))], [block("b1", open("new"))]);
    expect(carried[0].elements[0]).not.toHaveProperty("code");
  });
});
