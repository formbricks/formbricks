import { answer, choice, element, i18n, only, planFor, withSelections } from "./__mocks__/answers-setup";
import { describe, expect, test } from "vitest";
import { buildAnswerPlan, serializeAnswers } from "./answers";
import type { TV3ResponseAnswer } from "./resources";

const withRows = (responseAnswer: TV3ResponseAnswer) => {
  if (!("rows" in responseAnswer))
    throw new Error(`expected a matrix answer, got ${responseAnswer.elementType}`);
  return responseAnswer;
};

describe("matrix is keyed by localized labels, never ids", () => {
  const el = element({
    id: "q1",
    type: "matrix",
    rows: [choice("r1", "Speed"), choice("r2", "Price")],
    columns: [choice("col1", "Good"), choice("col2", "Bad")],
  });

  /**
   * The contract: "One entry per row the respondent answered. Rows left blank are omitted rather
   * than returned." A blank row was coming back as an `unmatched` entry — a row that was never
   * answered, reported as one whose column could not be resolved.
   */
  test("a row left blank is omitted rather than returned as unmatched", () => {
    const rows = withRows(answer([el], { q1: { Speed: "Good", Price: "" } })).rows;

    expect(rows.map((row) => row.rowId)).toEqual(["r1"]);
  });

  test("resolves both sides and keeps the stored key verbatim", () => {
    const rows = withRows(answer([el], { q1: { Speed: "Good" } })).rows;

    expect(rows[0]).toMatchObject({
      rawKey: "Speed",
      rowId: "r1",
      rowLabel: "Speed",
      columnId: "col1",
      columnLabel: "Good",
      rawValue: "Good",
      match: "label",
    });
  });

  test("a row that no longer resolves falls back to the stored key and nulls the ids", () => {
    const rows = withRows(answer([el], { q1: { Reliability: "Excellent" } })).rows;

    expect(rows[0]).toMatchObject({
      rawKey: "Reliability",
      rowId: null,
      rowLabel: "Reliability",
      columnId: null,
      columnLabel: null,
      match: "unmatched",
    });
  });
});

describe("unreadable values become unresolved rather than throwing or guessing", () => {
  test.each([
    ["openText holding an array", { id: "q1", type: "openText" }, ["a"]],
    ["nps holding a string", { id: "q1", type: "nps" }, "9"],
    ["matrix holding a string", { id: "q1", type: "matrix", rows: [], columns: [] }, "Good"],
    ["fileUpload holding a string", { id: "q1", type: "fileUpload", allowMultipleFiles: false }, "/a.png"],
    ["signature holding an array", { id: "q1", type: "signature", allowTypedSignature: true }, ["/a.png"]],
    ["signature holding a number", { id: "q1", type: "signature", allowTypedSignature: true }, 5],
    ["address holding an object", { id: "q1", type: "address" }, { city: "Lisboa" }],
  ])("%s", (_label, el, raw) => {
    const { answers, unresolved } = only([element(el)], { q1: raw });

    expect(answers).toEqual([]);
    expect(unresolved).toEqual([{ key: "q1", rawValue: raw, reason: "valueShapeMismatch" }]);
  });

  /**
   * A hidden field's value shares this map with answers, keyed by the field's name. Before the plan
   * knew the survey's declared fields it looked exactly like a deleted element, so every hidden
   * field on every response was published twice — once in `embeddedData[]` and once here as a
   * deletion that never happened.
   */
  test("a declared hidden field is neither an answer nor an unresolved deletion", () => {
    const plan = buildAnswerPlan(
      [{ id: "blk", name: "Block", elements: [element({ id: "q1", type: "openText" })] }],
      "default",
      ["plan"]
    );
    const { answers, unresolved } = serializeAnswers(plan, { q1: "answered", plan: "enterprise" }, undefined);

    expect(answers.map((a) => a.elementId)).toEqual(["q1"]);
    expect(unresolved).toEqual([]);
  });

  /**
   * The collision the ingest contract already settles: a question answer owns the address, so the
   * declared field is dropped at ingest (`element_id_collision`) and the value stored under that
   * key is the respondent's answer. Skipping it as a hidden field would relabel a real answer as
   * caller-supplied context, and hide it from the one collection it belongs in.
   */
  test("a declared field whose name is an element id does not suppress that element's answer", () => {
    const plan = buildAnswerPlan(
      [{ id: "blk", name: "Block", elements: [element({ id: "plan", type: "openText" })] }],
      "default",
      ["plan"]
    );
    const { answers, unresolved } = serializeAnswers(plan, { plan: "answered" }, undefined);

    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ elementId: "plan", valueText: "answered" });
    expect(unresolved).toEqual([]);
    expect(plan.ingestedStorageKeys.has("plan")).toBe(false);
  });

  /** Case-sensitive, like the ingest contract: `Plan` and `plan` are different storage slots. */
  test("a declared field differing only by case is still skipped as a hidden field", () => {
    const plan = buildAnswerPlan(
      [{ id: "blk", name: "Block", elements: [element({ id: "plan", type: "openText" })] }],
      "default",
      ["Plan"]
    );
    const { answers, unresolved } = serializeAnswers(plan, { plan: "answered", Plan: "hidden" }, undefined);

    expect(answers.map((a) => a.elementId)).toEqual(["plan"]);
    expect(unresolved).toEqual([]);
  });

  /**
   * `verifiedEmail` is the respondent's verified address, stamped into the answer map by the email
   * gate rather than sent by anyone. `unresolved[]` publishes `rawValue` verbatim, so reporting it
   * would put a real address in both views of every gated response.
   */
  test("a runtime-stamped system key is dropped rather than reported with its value", () => {
    const { answers, unresolved } = only([element({ id: "q1", type: "openText" })], {
      q1: "kept",
      verifiedEmail: "respondent@example.test",
    });

    expect(answers.map((a) => a.elementId)).toEqual(["q1"]);
    expect(unresolved).toEqual([]);
  });

  /**
   * The suppression is keyed on the element lookup failing first. A legacy survey can hold an
   * element whose id is one of those names, and its answer is a real answer.
   */
  test("an element whose id is a system key still serializes its answer", () => {
    const { answers, unresolved } = only([element({ id: "start", type: "openText" })], {
      start: "the answer",
    });

    expect(answers[0]).toMatchObject({ elementId: "start", valueText: "the answer" });
    expect(unresolved).toEqual([]);
  });

  /** `rawValue` is a four-shape union with no null member, so a JSON null cannot be reported. */
  test("a JSON null is skipped rather than emitted as an unreportable rawValue", () => {
    const { answers, unresolved } = only([element({ id: "q1", type: "openText" })], {
      q1: "kept",
      legacy_null: null,
    });

    expect(answers.map((a) => a.elementId)).toEqual(["q1"]);
    expect(unresolved).toEqual([]);
  });

  /**
   * The composite guard the module calls its own "never silently drop bytes" promise: an array
   * longer than the slot list cannot be mapped positionally without discarding the tail.
   */
  test("a composite array longer than its slot list is reported whole, not truncated", () => {
    const raw = ["a", "b", "c", "d", "e", "f", "g"];
    const { answers, unresolved } = only([element({ id: "q1", type: "address" })], { q1: raw });

    expect(answers).toEqual([]);
    expect(unresolved).toEqual([{ key: "q1", rawValue: raw, reason: "valueShapeMismatch" }]);
  });

  /**
   * The `valueShapeMismatch` twin of the orphan cases below. The element exists here, which is what
   * made this one easy to miss: `serializeOne` answering `valueShapeMismatch` says exactly that the
   * stored bytes do not fit it, so they are as likely to sit outside the four published shapes as an
   * orphan's. Casting shipped them verbatim into a field the committed schema types as one of four.
   */
  test.each([
    ["a matrix holding a number", "matrix", { "Row A": 5 }],
    ["a ranking holding numbers", "ranking", [1, 2]],
    ["an openText holding a boolean", "openText", true],
    ["a nested array", "openText", [["a"]]],
  ])("%s is reported nowhere rather than published", (_label, type, raw) => {
    const { answers, unresolved } = only([element({ id: "q1", type: type })], {
      q1: raw,
    });

    expect(answers).toEqual([]);
    expect(unresolved).toEqual([]);
  });

  test("a key with no element in the current definition is reported, not dropped", () => {
    const { answers, unresolved } = only([element({ id: "q1", type: "openText" })], {
      q1: "kept",
      gone: "also kept",
    });

    expect(answers).toHaveLength(1);
    expect(unresolved).toEqual([{ key: "gone", rawValue: "also kept", reason: "elementNotInSurvey" }]);
  });

  test("one bad value does not stop the others", () => {
    const { answers, unresolved } = only(
      [element({ id: "q1", type: "openText" }), element({ id: "q2", type: "nps" })],
      { q1: ["bad"], q2: 10 }
    );

    expect(answers).toHaveLength(1);
    expect(unresolved).toHaveLength(1);
  });
});

describe("position, order and timing", () => {
  const els = [
    element({ id: "q1", type: "openText" }),
    element({ id: "q2", type: "openText" }),
    element({ id: "q3", type: "openText" }),
  ];

  test("answers come back in survey order regardless of the stored key order", () => {
    const { answers } = only(els, { q3: "c", q1: "a", q2: "b" });

    expect(answers.map((a) => a.elementId)).toEqual(["q1", "q2", "q3"]);
    expect(answers.map((a) => a.position)).toEqual([1, 2, 3]);
  });

  test("timing converts to seconds", () => {
    expect(answer(els, { q1: "a" }, { q1: 4321.6 })).toMatchObject({ durationSeconds: 4.322 });
  });

  test("an element with no timing carries no duration at all", () => {
    expect(answer(els, { q1: "a" }, { q2: 1000 })).not.toHaveProperty("durationSeconds");
  });

  /**
   * The stored ttc is deliberately unbounded so pre-clamp rows still parse, and the contract
   * publishes `0 <= durationSeconds <= 86400`. Without clamping on read, a real historical row makes
   * the API violate its own schema.
   */
  test.each([
    ["a tab left open for days", 200_000_000, 86_400],
    ["a negative reading", -5_000, 0],
  ])("%s is clamped into the published range", (_label, ms, expected) => {
    expect(answer(els, { q1: "a" }, { q1: ms })).toMatchObject({ durationSeconds: expected });
  });
});

describe("labels resolve in the response's language", () => {
  test("the element label is the localized headline", () => {
    const el = element({
      id: "q1",
      type: "openText",
      headline: i18n("How satisfied?", { de: "Wie zufrieden?" }),
    });
    const { answers } = serializeAnswers(planFor([el], "de"), { q1: "sehr" }, undefined);

    expect(answers[0].elementLabel).toBe("Wie zufrieden?");
  });

  /** ENG-3682: paragraphs and list items used to glue together ("First lineSecond line"). */
  test("the element label separates the paragraphs and list items of an HTML headline", () => {
    const el = element({
      id: "q1",
      type: "openText",
      headline: i18n("<p>First line</p><ul><li>one</li><li>two</li></ul>"),
    });
    const { answers } = serializeAnswers(planFor([el]), { q1: "x" }, undefined);

    expect(answers[0].elementLabel).toBe("First line one two");
  });

  /** The ENG-2001 fallback: a blank translation must not blank the label. */
  test("an untranslated headline falls back to the default rather than going empty", () => {
    const el = element({ id: "q1", type: "openText", headline: i18n("How satisfied?", { de: "" }) });
    const { answers } = serializeAnswers(planFor([el], "de"), { q1: "x" }, undefined);

    expect(answers[0].elementLabel).toBe("How satisfied?");
  });

  test("choice matching uses the same language as the labels", () => {
    const el = element({
      id: "q1",
      type: "multipleChoiceSingle",
      choices: [{ id: "c1", label: i18n("Blue", { de: "Blau" }) }],
    });
    const { answers } = serializeAnswers(planFor([el], "de"), { q1: "Blau" }, undefined);
    expect(withSelections(answers[0]).selections[0]).toMatchObject({ optionId: "c1", match: "label" });
  });
});

/**
 * The third boundary where stored bytes reach the wire, and the one a live smoke found after the
 * other two were fixed: an orphaned `data` key is reported with its value verbatim. The `null` skip
 * nearby covers the shape that is easiest to picture; `["a", 1]` and `{ a: 5 }` are just as far
 * outside `rawValue`'s four-shape union.
 */
describe("what an orphaned key may publish as rawValue", () => {
  const orphan = (raw: unknown) =>
    serializeAnswers(buildAnswerPlan([], "default", []), { orphan: raw } as never, undefined).unresolved;

  test.each([
    ["an array with a non-string item", ["a", 1]],
    ["a record with a non-string value", { a: 5 }],
    ["a boolean", true],
    ["a nested array", [["a"]]],
  ])("%s is reported nowhere rather than published", (_label, raw) => {
    expect(orphan(raw)).toEqual([]);
  });

  test.each([
    ["a string", "kept"],
    ["a number", 7],
    ["a string array", ["a", "b"]],
    ["a string record", { row: "column" }],
  ])("%s the union declares is still reported", (_label, raw) => {
    expect(orphan(raw)).toEqual([{ key: "orphan", rawValue: raw, reason: "elementNotInSurvey" }]);
  });
});

describe("a block with no elements array (ENG-2497)", () => {
  test("is skipped, and the other blocks' elements keep their positions", () => {
    const plan = buildAnswerPlan(
      [
        { id: "empty", name: "Legacy block" },
        { id: "blk", name: "Block", elements: [element({ id: "q1", type: "openText" })] },
      ] as never,
      "default"
    );

    expect(serializeAnswers(plan, { q1: "answered" }, undefined).answers).toMatchObject([
      { elementId: "q1", position: 1, valueText: "answered" },
    ]);
  });
});
