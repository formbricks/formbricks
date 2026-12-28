import { describe, expect, test } from "vitest";
import type { TLinkedEmbeddedField } from "../embedded-data-resolver";
import {
  type TDeclaredFieldSource,
  collectDeclaredFieldNames,
  describeDeclaredFieldNameError,
  validateNewDeclaredFields,
  validateNewQuestionCodeClashes,
} from "./declared-field-guard";
import { TValidateIdErrorCode } from "./validation";

/** A survey's declared fields, spelled the way `TSurvey` carries them. */
const declared = (fields: { variables?: string[]; hiddenFields?: string[] }): TDeclaredFieldSource => ({
  variables: fields.variables?.map((name) => ({ id: `var_${name}`, name, type: "text", value: "" })),
  hiddenFields: fields.hiddenFields === undefined ? undefined : { fieldIds: fields.hiddenFields },
});

describe("validateNewDeclaredFields", () => {
  test("reports reserved names and clashes together", () => {
    expect(
      validateNewDeclaredFields({
        existing: {},
        incoming: declared({ variables: ["country", "plan"], hiddenFields: ["plan"] }),
      })
    ).toEqual([
      { code: TValidateIdErrorCode.Reserved, field: "country" },
      { code: TValidateIdErrorCode.Duplicate, field: "plan" },
    ]);
  });

  test("a name refused as reserved is not reported a second time as a clash", () => {
    const errors = validateNewDeclaredFields({
      existing: {},
      incoming: declared({ variables: ["country"], hiddenFields: ["country"] }),
    });

    expect(errors).toEqual([{ code: TValidateIdErrorCode.Reserved, field: "country" }]);
  });

  test("a name in both clashes is reported once", () => {
    expect(
      validateNewDeclaredFields({
        existing: {},
        incoming: {
          ...declared({ variables: ["plan"], hiddenFields: ["plan"] }),
          blocks: [{ elements: [{ id: "plan" }] }],
        },
      })
    ).toEqual([{ code: TValidateIdErrorCode.Duplicate, field: "plan" }]);
  });

  test("grandfathers a reserved name and a clash the survey already holds", () => {
    const survey = declared({ variables: ["country", "first_name"], hiddenFields: ["first_name"] });

    expect(validateNewDeclaredFields({ existing: survey, incoming: survey })).toEqual([]);
  });

  test("the clash sentence says what is wrong without claiming the other side came first", () => {
    const [error] = validateNewDeclaredFields({
      existing: {},
      incoming: declared({ variables: ["plan"], hiddenFields: ["plan"] }),
    });

    expect(describeDeclaredFieldNameError(error)).toBe(
      'Field name "plan" cannot be used: a second field in this survey would carry that name, and recall and logic address fields by name.'
    );
  });
});

/**
 * ENG-3228: the V2 carrier. A payload that declares its fields as rows says everything the two
 * legacy keys said and more, so the guard has to read it instead of them — otherwise a panel edit
 * would pass the reserved-name and clash checks by declaring nothing the guard can see.
 */
describe("the embeddedFields carrier", () => {
  const entry = (
    name: string,
    source: "computed" | "ingested",
    overrides: { key?: string; storageKey?: string } = {}
  ): TLinkedEmbeddedField => ({
    field: {
      key: overrides.key ?? null,
      name,
      source,
      dataType: "string",
      defaultValue: null,
      locked: false,
    },
    link: { storageKey: overrides.storageKey ?? name },
  });

  test("names a computed field by its name and an ingested one by its storage key", () => {
    // Not the same column for both: recall addresses a variable by name and a hidden field by the
    // key its value arrives under, which is exactly what the legacy columns carried.
    expect(
      collectDeclaredFieldNames({
        embeddedFields: [entry("score", "computed"), entry("Plan tier", "ingested", { storageKey: "plan" })],
      })
    ).toEqual(["score", "plan"]);
  });

  test("takes precedence over the legacy keys in the same payload", () => {
    expect(
      collectDeclaredFieldNames({
        embeddedFields: [entry("score", "computed")],
        ...declared({ variables: ["ignored_variable"], hiddenFields: ["ignored_hidden_field"] }),
      })
    ).toEqual(["score"]);
  });

  test("refuses a newly declared reserved name, like any other carrier", () => {
    expect(
      validateNewDeclaredFields({
        existing: {},
        incoming: { embeddedFields: [entry("country", "ingested")] },
      })
    ).toEqual([{ code: TValidateIdErrorCode.Reserved, field: "country" }]);
  });

  test("grandfathers a reserved name the survey's rows already hold", () => {
    const survey = { embeddedFields: [entry("country", "ingested")] };

    expect(validateNewDeclaredFields({ existing: survey, incoming: survey })).toEqual([]);
  });

  test("refuses a computed and an ingested field that would share a name", () => {
    expect(
      validateNewDeclaredFields({
        existing: {},
        incoming: { embeddedFields: [entry("plan", "computed"), entry("plan", "ingested")] },
      })
    ).toEqual([{ code: TValidateIdErrorCode.Duplicate, field: "plan" }]);
  });

  describe("a newly linked shared field", () => {
    test("is checked by its library key against the survey's local names", () => {
      // The link is authored here even though the definition is not, so its key enters this survey's
      // recall namespace for the first time and has to be checked like any other new name.
      expect(
        validateNewDeclaredFields({
          existing: { embeddedFields: [entry("plan", "computed")] },
          incoming: {
            embeddedFields: [
              entry("plan", "computed"),
              entry("Plan tier", "ingested", { key: "plan", storageKey: "plan" }),
            ],
          },
        })
      ).toEqual([{ code: TValidateIdErrorCode.Duplicate, field: "plan" }]);
    });

    test("is named by its key rather than its label, which is never an identifier", () => {
      // A library field displayed as `Plan tier` is perfectly legal; checking the label would refuse
      // every link to one, because `validateId` demands a safe identifier from a new name.
      expect(
        validateNewDeclaredFields({
          existing: {},
          incoming: {
            embeddedFields: [entry("Plan tier", "computed", { key: "plan_tier", storageKey: "cuid_1" })],
          },
        })
      ).toEqual([]);
    });

    test("clashes case-insensitively, like every other name here", () => {
      expect(
        validateNewDeclaredFields({
          existing: { embeddedFields: [entry("Plan", "computed")] },
          incoming: {
            embeddedFields: [
              entry("Plan", "computed"),
              entry("Plan tier", "ingested", { key: "plan", storageKey: "plan" }),
            ],
          },
        })
      ).toEqual([{ code: TValidateIdErrorCode.Duplicate, field: "plan" }]);
    });
  });
});

describe("validateNewQuestionCodeClashes (ENG-6778)", () => {
  /** Blocks holding one coded element per code, as `TSurvey.blocks` carries them. */
  const coded = (...codes: string[]) => [{ elements: codes.map((code, i) => ({ id: `e${i}`, code })) }];

  const codeClashes = (params: { existing: TDeclaredFieldSource; incoming: TDeclaredFieldSource }) =>
    validateNewQuestionCodeClashes(params).map((error) => error.field);

  test("a new hidden field may not take a question code, ignoring case", () => {
    expect(
      codeClashes({
        existing: { blocks: coded("q1") },
        incoming: { ...declared({ hiddenFields: ["Q1"] }), blocks: coded("q1") },
      })
    ).toEqual(["Q1"]);
  });

  test("a new variable may not take a question code", () => {
    expect(
      codeClashes({
        existing: { blocks: coded("score") },
        incoming: { ...declared({ variables: ["score"] }), blocks: coded("score") },
      })
    ).toEqual(["score"]);
  });

  test("a create declaring both under one name is refused", () => {
    expect(
      validateNewQuestionCodeClashes({
        existing: {},
        incoming: { ...declared({ hiddenFields: ["plan"] }), blocks: coded("plan") },
      })
    ).toEqual([{ code: TValidateIdErrorCode.Duplicate, field: "plan" }]);
  });

  test("a clash the survey already holds is grandfathered", () => {
    const both = { ...declared({ hiddenFields: ["plan"] }), blocks: coded("plan") };
    expect(codeClashes({ existing: both, incoming: both })).toEqual([]);
  });

  test("blocks the payload does not carry are the survey's current ones", () => {
    expect(
      codeClashes({
        existing: { blocks: coded("plan") },
        incoming: declared({ hiddenFields: ["plan"] }),
      })
    ).toEqual(["plan"]);
  });

  test("distinct names, uncoded elements and malformed blocks never clash", () => {
    expect(
      codeClashes({
        existing: {},
        incoming: {
          ...declared({ hiddenFields: ["plan"] }),
          blocks: [{ elements: [{ id: "plan" }, null] }, "nope", { elements: [{ id: "x", code: "q1" }] }],
        },
      })
    ).toEqual([]);
  });

  test("validateNewDeclaredFields reports it once, with the other clashes", () => {
    const errors = validateNewDeclaredFields({
      existing: { blocks: coded("plan") },
      incoming: { ...declared({ hiddenFields: ["plan"] }), blocks: coded("plan") },
    });
    expect(errors).toEqual([{ code: TValidateIdErrorCode.Duplicate, field: "plan" }]);
  });
});
