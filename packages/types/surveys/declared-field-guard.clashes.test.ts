import { describe, expect, test } from "vitest";
import {
  type TDeclaredFieldSource,
  validateNewDeclaredFieldClashes,
  validateNewElementIdClashes,
} from "./declared-field-guard";
import { TValidateIdErrorCode } from "./validation";

/** A survey's declared fields, spelled the way `TSurvey` carries them. */
const declared = (fields: { variables?: string[]; hiddenFields?: string[] }): TDeclaredFieldSource => ({
  variables: fields.variables?.map((name) => ({ id: `var_${name}`, name, type: "text", value: "" })),
  hiddenFields: fields.hiddenFields === undefined ? undefined : { fieldIds: fields.hiddenFields },
});

const clashes = (params: { existing: TDeclaredFieldSource; incoming: TDeclaredFieldSource }): string[] =>
  validateNewDeclaredFieldClashes(params).map((error) => error.field);

// ENG-2933: `PUT /api/v1/management/surveys/{id}` accepted a variable named after one of the survey's
// hidden fields. The editor and v3 both refuse it, and the reconcile cannot catch it (a variable is
// stored under its id, a hidden field under its name), so the name guard is where it belongs.
describe("validateNewDeclaredFieldClashes", () => {
  describe("a new clash is refused", () => {
    test("a variable may not take an existing hidden field's name", () => {
      expect(
        clashes({
          existing: declared({ hiddenFields: ["plan"] }),
          incoming: declared({ hiddenFields: ["plan"], variables: ["plan"] }),
        })
      ).toEqual(["plan"]);
    });

    test("a hidden field may not take an existing variable's name", () => {
      expect(
        clashes({
          existing: declared({ variables: ["score"] }),
          incoming: declared({ variables: ["score"], hiddenFields: ["score"] }),
        })
      ).toEqual(["score"]);
    });

    test("a create may not declare both sides under one name", () => {
      expect(
        clashes({
          existing: {},
          incoming: declared({ variables: ["plan"], hiddenFields: ["plan"] }),
        })
      ).toEqual(["plan"]);
    });

    test("matching is case-insensitive, as in the editor and v3", () => {
      expect(
        clashes({
          existing: declared({ hiddenFields: ["Plan"] }),
          incoming: declared({ hiddenFields: ["Plan"], variables: ["plan"] }),
        })
      ).toEqual(["plan"]);
    });

    test("reports the Duplicate code the editor's Embedded Data card reports for the same clash", () => {
      expect(
        validateNewDeclaredFieldClashes({
          existing: declared({ hiddenFields: ["plan"] }),
          incoming: declared({ hiddenFields: ["plan"], variables: ["plan"] }),
        })
      ).toEqual([{ code: TValidateIdErrorCode.Duplicate, field: "plan" }]);
    });

    test("the error names the side the write introduces", () => {
      // The variable already existed, so the hidden field is the newcomer — and the message should
      // echo the spelling the caller just sent, not the one already stored.
      expect(
        clashes({
          existing: declared({ variables: ["plan"] }),
          incoming: declared({ variables: ["plan"], hiddenFields: ["Plan"] }),
        })
      ).toEqual(["Plan"]);
      expect(
        clashes({
          existing: declared({ hiddenFields: ["plan"] }),
          incoming: declared({ hiddenFields: ["plan"], variables: ["PLAN"] }),
        })
      ).toEqual(["PLAN"]);
    });
  });

  describe("grandfathering", () => {
    // 46 production surveys hold this state (`first_name`, `brand`, `score`, ...). Their plain
    // read-modify-write PUT resends both sides, and a blanket refusal would break every one of them.
    const holdsClash = declared({ variables: ["first_name", "score"], hiddenFields: ["first_name", "plan"] });

    test("a survey that already holds the clash may resend it", () => {
      expect(clashes({ existing: holdsClash, incoming: holdsClash })).toEqual([]);
    });

    test("grandfathering survives a case change on either side", () => {
      expect(
        clashes({
          existing: declared({ variables: ["First_Name"], hiddenFields: ["first_name"] }),
          incoming: declared({ variables: ["first_name"], hiddenFields: ["FIRST_NAME"] }),
        })
      ).toEqual([]);
    });

    test("a grandfathered clash does not license a new one", () => {
      expect(
        clashes({
          existing: holdsClash,
          incoming: declared({
            variables: ["first_name", "score", "plan"],
            hiddenFields: ["first_name", "plan"],
          }),
        })
      ).toEqual(["plan"]);
    });

    test("the reprieve is per pair: a name that is only a variable today is not grandfathered as a clash", () => {
      // `score` is declared (as a variable), so the reserved-name guard would grandfather it — but
      // no hidden field shares it yet, so adding one is a NEW clash.
      expect(
        clashes({
          existing: holdsClash,
          incoming: declared({
            variables: ["first_name", "score"],
            hiddenFields: ["first_name", "plan", "score"],
          }),
        })
      ).toEqual(["score"]);
    });

    test("dropping one side spends the reprieve", () => {
      // The save that drops the variable passes; after it the survey no longer holds the clash, so
      // adding the variable back is refused like any new clash.
      expect(
        clashes({
          existing: holdsClash,
          incoming: declared({ variables: ["score"], hiddenFields: ["first_name", "plan"] }),
        })
      ).toEqual([]);
      expect(
        clashes({
          existing: declared({ variables: ["score"], hiddenFields: ["first_name", "plan"] }),
          incoming: declared({ variables: ["score", "first_name"], hiddenFields: ["first_name", "plan"] }),
        })
      ).toEqual(["first_name"]);
    });
  });

  describe("what the write leaves in place", () => {
    test("a carrier the payload never mentions is the survey's current one", () => {
      // The reconcile carries an unmentioned carrier's rows over unchanged, so a payload that sends
      // only `variables` still ends up beside the hidden fields it did not mention.
      expect(
        clashes({
          existing: declared({ hiddenFields: ["plan"] }),
          incoming: declared({ variables: ["plan"] }),
        })
      ).toEqual(["plan"]);
      expect(
        clashes({
          existing: declared({ variables: ["plan"] }),
          incoming: declared({ hiddenFields: ["plan"] }),
        })
      ).toEqual(["plan"]);
    });

    test("a null carrier is treated as unmentioned, not as empty", () => {
      expect(
        clashes({
          existing: declared({ hiddenFields: ["plan"] }),
          incoming: { variables: declared({ variables: ["plan"] }).variables, hiddenFields: null },
        })
      ).toEqual(["plan"]);
    });

    test("moving a name across namespaces in one write is not a clash", () => {
      // Hidden field `plan` becomes variable `plan`: after the write only one field carries the name.
      expect(
        clashes({
          existing: declared({ hiddenFields: ["plan"] }),
          incoming: declared({ hiddenFields: [], variables: ["plan"] }),
        })
      ).toEqual([]);
    });

    test("distinct names never clash", () => {
      expect(
        clashes({
          existing: {},
          incoming: declared({ variables: ["score", "tier"], hiddenFields: ["plan", "user_region"] }),
        })
      ).toEqual([]);
    });
  });
});

describe("validateNewElementIdClashes", () => {
  /** Blocks holding one element per id, as `TSurvey.blocks` carries them. */
  const blocks = (...elementIds: string[]) => [{ elements: elementIds.map((id) => ({ id })) }];

  const elementClashes = (params: { existing: TDeclaredFieldSource; incoming: TDeclaredFieldSource }) =>
    validateNewElementIdClashes(params).map((error) => error.field);

  describe("a new clash is refused", () => {
    test("a hidden field may not take an existing element's id", () => {
      expect(
        elementClashes({
          existing: { blocks: blocks("plan") },
          incoming: { ...declared({ hiddenFields: ["plan"] }), blocks: blocks("plan") },
        })
      ).toEqual(["plan"]);
    });

    test("an element may not take an existing hidden field's name", () => {
      expect(
        elementClashes({
          existing: { ...declared({ hiddenFields: ["plan"] }), blocks: blocks("q1") },
          incoming: { ...declared({ hiddenFields: ["plan"] }), blocks: blocks("plan") },
        })
      ).toEqual(["plan"]);
    });

    test("a create may not declare both under one name", () => {
      expect(
        validateNewElementIdClashes({
          existing: {},
          incoming: { ...declared({ hiddenFields: ["plan"] }), blocks: blocks("plan") },
        })
      ).toEqual([{ code: TValidateIdErrorCode.Duplicate, field: "plan" }]);
    });

    test("matching is case-insensitive, and the error names the side the write introduces", () => {
      // Only an exact match is dead at storage, but recall and logic address both by name — so the
      // editor and v3 refuse a case variant, and so does this.
      expect(
        elementClashes({
          existing: { blocks: blocks("Plan") },
          incoming: { ...declared({ hiddenFields: ["plan"] }), blocks: blocks("Plan") },
        })
      ).toEqual(["plan"]);
      expect(
        elementClashes({
          existing: { ...declared({ hiddenFields: ["plan"] }), blocks: [] },
          incoming: { ...declared({ hiddenFields: ["plan"] }), blocks: blocks("PLAN") },
        })
      ).toEqual(["PLAN"]);
    });

    test("an ingested row is checked by its storage key", () => {
      expect(
        elementClashes({
          existing: { blocks: blocks("plan") },
          incoming: {
            embeddedFields: [
              {
                field: {
                  key: null,
                  name: "Plan tier",
                  source: "ingested",
                  dataType: "string",
                  defaultValue: null,
                  locked: false,
                },
                link: { storageKey: "plan" },
              },
            ],
            blocks: blocks("plan"),
          },
        })
      ).toEqual(["plan"]);
    });
  });

  describe("grandfathering", () => {
    const holdsClash = { ...declared({ hiddenFields: ["plan", "tier"] }), blocks: blocks("plan") };

    test("a survey that already holds the clash may resend it", () => {
      expect(elementClashes({ existing: holdsClash, incoming: holdsClash })).toEqual([]);
    });

    test("a grandfathered clash does not license a new one", () => {
      expect(
        elementClashes({
          existing: holdsClash,
          incoming: { ...declared({ hiddenFields: ["plan", "tier"] }), blocks: blocks("plan", "tier") },
        })
      ).toEqual(["tier"]);
    });
  });

  describe("what the write leaves in place", () => {
    test("blocks the payload never mentions are the survey's current ones", () => {
      expect(
        elementClashes({
          existing: { blocks: blocks("plan") },
          incoming: declared({ hiddenFields: ["plan"] }),
        })
      ).toEqual(["plan"]);
    });

    test("empty blocks are the survey's current ones too, because the update keeps them", () => {
      expect(
        elementClashes({
          existing: { blocks: blocks("plan") },
          incoming: { ...declared({ hiddenFields: ["plan"] }), blocks: [] },
        })
      ).toEqual(["plan"]);
    });

    test("a variable under an element's id is out of scope here", () => {
      // A variable is stored under its cuid, not its name, so it never loses its value to an answer.
      expect(
        elementClashes({
          existing: {},
          incoming: { ...declared({ variables: ["plan"] }), blocks: blocks("plan") },
        })
      ).toEqual([]);
    });

    test("malformed draft blocks are skipped rather than thrown on", () => {
      // The draft save runs the guard over blocks `ZSurveyDraft` only checks as records.
      expect(
        elementClashes({
          existing: {},
          incoming: {
            ...declared({ hiddenFields: ["plan"] }),
            blocks: [null, {}, { elements: "plan" }, { elements: [null, { id: 7 }, { id: "plan" }] }],
          },
        })
      ).toEqual(["plan"]);
    });
  });
});
