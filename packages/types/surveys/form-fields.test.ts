import { describe, expect, test } from "vitest";
import { validateSurveyCodes } from "./codes";
import { ZSurveyElement } from "./elements";
import { carryOverCodes, fillMissingCodes } from "./fill-missing-codes";
import {
  MAX_FORM_FIELDS,
  getAnswerByFormFieldPath,
  getFormFieldAnswer,
  hasFormFieldAnswer,
  listFormFieldAnswers,
  parseFormFieldPath,
  toFormFieldPath,
  withFormRequiredInBlocks,
} from "./form-fields";
import { getPublishedLockViolations } from "./published-lock";

const field = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  label: { default: id },
  required: false,
  inputType: "text",
  ...extra,
});
const form = (id: string, fields: unknown[], extra: Record<string, unknown> = {}) => ({
  id,
  type: "formFields",
  headline: { default: "Your details" },
  required: false,
  fields,
  ...extra,
});
const text = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: "openText",
  headline: { default: id },
  required: false,
  ...extra,
});
const block = (...elements: unknown[]) => [{ id: "b1", name: "Block 1", elements }];
const fieldCodes = (blocks: { elements: unknown[] }[], elementIndex = 0) =>
  (blocks[0].elements[elementIndex] as { fields: { code?: string }[] }).fields.map((f) => f.code);

describe("form field id", () => {
  test("cannot be a name every object has", () => {
    expect(ZSurveyElement.safeParse(form("el", [field("constructor")])).success).toBe(false);
    expect(ZSurveyElement.safeParse(form("el", [field("company")])).success).toBe(true);
  });
});

describe("form element id", () => {
  test("cannot be `person`, whose paths name contact attributes", () => {
    expect(ZSurveyElement.safeParse(form("person", [field("email")])).success).toBe(false);
    expect(ZSurveyElement.safeParse(text("person")).success).toBe(true);
  });
});

describe("numbering default field codes", () => {
  test("does not count on from a long number the author typed", () => {
    const code = "a".repeat(30);
    const blocks = block(form("el", [field("a", { code: `${code}_999999999` }), field("b")], { code }));
    expect(fieldCodes(fillMissingCodes(blocks, []))).toEqual([`${code}_999999999`, `${code}_1`]);
  });
});

describe("numbering after the largest default field code", () => {
  test("starts over at the first free number", () => {
    const blocks = block(
      form("el", [field("a", { code: "q1_9999" }), field("b", { code: "q1_1" }), field("c")], { code: "q1" })
    );
    expect(fieldCodes(fillMissingCodes(blocks, []))).toEqual(["q1_9999", "q1_1", "q1_2"]);
  });
});

describe("form field path", () => {
  test("round-trips an element id and a field id", () => {
    expect(parseFormFieldPath(toFormFieldPath("el-1", "f_2"))).toEqual({ elementId: "el-1", fieldId: "f_2" });
  });

  test.each(["plain", ".x", "x.", "a.b.c", "a.b c"])("%s names no form field", (path) => {
    expect(parseFormFieldPath(path)).toBeNull();
  });
});

describe("reading an answer", () => {
  test("a blank, missing or inherited entry is no answer", () => {
    const answer = { a: "Acme", b: "  " };
    expect(getFormFieldAnswer(answer, "a")).toBe("Acme");
    expect(getFormFieldAnswer(answer, "b")).toBeUndefined();
    expect(getFormFieldAnswer(answer, "constructor")).toBeUndefined();
    expect(getFormFieldAnswer(["Acme"], "0")).toBeUndefined();
    expect(getFormFieldAnswer(undefined, "a")).toBeUndefined();
  });

  test("by path", () => {
    expect(getAnswerByFormFieldPath({ el: { a: "Acme" } }, "el.a")).toBe("Acme");
    expect(getAnswerByFormFieldPath({ el: { a: "Acme" } }, "el")).toBeUndefined();
    expect(getAnswerByFormFieldPath({}, "constructor.name")).toBeUndefined();
  });

  test("lists answers in field order, whatever the stored order", () => {
    const element = { fields: [{ id: "a" }, { id: "b" }, { id: "c" }] };
    expect(listFormFieldAnswers(element, { c: "3", a: "1" }).map((entry) => entry.value)).toEqual([
      "1",
      undefined,
      "3",
    ]);
  });

  test("a form with only blanks has no answer", () => {
    expect(hasFormFieldAnswer({ a: "", b: " " })).toBe(false);
    expect(hasFormFieldAnswer({ a: "", b: "x" })).toBe(true);
    expect(hasFormFieldAnswer("x")).toBe(false);
  });
});

describe("element schema", () => {
  test("holds 1 to 20 fields with unique, dot-free ids", () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => field(`f${String(index)}`));
    expect(ZSurveyElement.safeParse(form("el", many(1))).success).toBe(true);
    expect(ZSurveyElement.safeParse(form("el", many(MAX_FORM_FIELDS))).success).toBe(true);
    expect(ZSurveyElement.safeParse(form("el", many(MAX_FORM_FIELDS + 1))).success).toBe(false);
    expect(ZSurveyElement.safeParse(form("el", [])).success).toBe(false);
    expect(ZSurveyElement.safeParse(form("el", [field("a"), field("a")])).success).toBe(false);
    expect(ZSurveyElement.safeParse(form("el", [field("a.b")])).success).toBe(false);
  });

  test("a field defaults to optional text", () => {
    const parsed = ZSurveyElement.parse(form("el", [{ id: "a", label: { default: "Name" } }]));
    expect("fields" in parsed && parsed.fields[0]).toMatchObject({
      required: false,
      inputType: "text",
    });
  });
});

describe("required", () => {
  test("follows the fields, whatever was sent", () => {
    const [{ elements }] = withFormRequiredInBlocks(
      block(
        form("on", [field("a", { required: true })]),
        form("off", [field("a")], { required: true }),
        text("other", { required: true })
      )
    );
    expect(elements.map((element) => (element as { required: boolean }).required)).toEqual([
      true,
      false,
      true,
    ]);
  });

  test("keeps the block's identity when nothing changes", () => {
    const blocks = block(form("off", [field("a")]));
    expect(withFormRequiredInBlocks(blocks)[0]).toBe(blocks[0]);
  });
});

describe("field codes", () => {
  test("default to the question code and the position", () => {
    const filled = fillMissingCodes(block(form("el", [field("a"), field("b")], { code: "q5" })), []);
    expect(fieldCodes(filled)).toEqual(["q5_1", "q5_2"]);
  });

  test("a new field takes the next number; reordering and codes already set change nothing", () => {
    const filled = fillMissingCodes(
      block(
        form("el", [field("b", { code: "q5_2" }), field("c"), field("a", { code: "website" })], {
          code: "q5",
        })
      ),
      []
    );
    expect(fieldCodes(filled)).toEqual(["q5_2", "q5_3", "website"]);
  });

  test("a default steps around question codes, Embedded Data names and derived columns", () => {
    const filled = fillMissingCodes(
      block(form("el", [field("a"), field("b")], { code: "q5" }), text("t", { code: "q5_1" }), {
        ...text("m"),
        type: "multipleChoiceMulti",
        code: "q5_3",
        choices: [{ id: "c", code: "1" }],
      }),
      ["q5_2"]
    );
    expect(fieldCodes(filled)).toEqual(["q5_4", "q5_5"]);
    expect(validateSurveyCodes({ blocks: filled, embeddedDataNames: ["q5_2"] })).toEqual([]);
  });

  test("a replaced block keeps its field codes by id", () => {
    const stored = block(form("el", [field("a", { code: "org" })], { code: "q1" }));
    expect(fieldCodes(carryOverCodes(stored, block(form("el", [field("n"), field("a")]))))).toEqual([
      undefined,
      "org",
    ]);
  });

  test.each([
    ["Org", "invalid_format"],
    ["1st", "invalid_format"],
    ["a__b", "invalid_format"],
    ["outcome", "invalid_format"],
    ["q1", "duplicate_question_code"],
    ["taken", "duplicate_question_code"],
    ["plan", "clashes_embedded_data"],
    ["textid", "clashes_question_id"],
    ["q3_1", "clashes_export_column"],
    ["dupe", "duplicate_field_code"],
  ])("%s is refused as %s, at the field's code", (code, kind) => {
    const issues = validateSurveyCodes({
      blocks: block(
        form("el", [field("z", { code: "dupe" }), field("a", { code })], { code: "q1" }),
        text("textid", { code: "taken" }),
        { ...text("m"), type: "multipleChoiceMulti", code: "q3", choices: [{ id: "c", code: "1" }] }
      ),
      embeddedDataNames: ["plan"],
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind, path: ["blocks", 0, "elements", 0, "fields", 1, "code"] });
  });

  test("a published survey locks field codes and nothing else about a field", () => {
    const stored = {
      status: "inProgress",
      blocks: block(form("el", [field("a", { code: "org" }), field("b")])),
    };
    const next = (fields: unknown[]) => ({ blocks: block(form("el", fields)) });
    expect(getPublishedLockViolations(stored, next([field("a", { code: "company" })]))).toEqual([
      expect.objectContaining({
        kind: "field_code_changed",
        path: ["blocks", 0, "elements", 0, "fields", 0, "code"],
      }),
    ]);
    const relabelled = field("a", { code: "org", label: { default: "New" }, required: true });
    expect(getPublishedLockViolations(stored, next([field("n"), relabelled]))).toEqual([]);
    expect(
      getPublishedLockViolations({ ...stored, status: "draft" }, next([field("a", { code: "x" })]))
    ).toEqual([]);
  });
});
