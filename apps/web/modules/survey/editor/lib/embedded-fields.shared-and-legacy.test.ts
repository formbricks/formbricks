import { computed, ingested, sharedRow } from "./__mocks__/embedded-fields-fixtures";
import type { TFunction } from "i18next";
import { describe, expect, test, vi } from "vitest";
import {
  linkedToDesiredEmbeddedFields,
  toLegacyEmbeddedFields,
} from "@formbricks/types/embedded-data-mapping";
import { type TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import { TValidateIdErrorCode } from "@formbricks/types/surveys/validation";
import {
  getEmbeddedFieldErrorMessage,
  isEmbeddedFieldNameTaken,
  isPromotableEmbeddedField,
  listLinkableSharedFields,
  removeEmbeddedField,
  toSharedEntry,
  upsertEmbeddedField,
} from "./embedded-fields";

describe("listLinkableSharedFields", () => {
  const library = [
    sharedRow({ id: "ed_plan", key: "plan" }),
    sharedRow({ id: "ed_score", key: "score", source: "computed", name: "Score" }),
  ];
  const linkable = (
    embeddedFields: TLinkedEmbeddedField[],
    persistedFields = embeddedFields,
    takenIds: string[] = []
  ) => listLinkableSharedFields({ library, embeddedFields, persistedFields, takenIds }).map((row) => row.key);

  test("offers every row a survey with no fields can take", () => {
    expect(linkable([])).toEqual(["plan", "score"]);
  });

  test("leaves out a row the survey already links", () => {
    expect(linkable([toSharedEntry(library[0], "plan")])).toEqual(["score"]);
  });

  // `@@unique([surveyId, storageKey])` would refuse the link: an ingested field's address IS its key.
  test("leaves out a row whose address a local field already holds", () => {
    expect(linkable([ingested("plan")])).toEqual(["score"]);
  });

  // The same ids a new local field is refused against. For the ingested `plan` the save refuses it
  // too (ENG-3142): a question `plan` owns `response.data.plan`, so the field could never hold a value.
  test("leaves out a row whose name is an element or ending id, in any case", () => {
    expect(linkable([], [], ["Plan", "score"])).toEqual([]);
  });

  // Recall and logic address fields by name across both namespaces, so a survey with a local
  // computed `plan` cannot also take the library's ingested `plan`.
  test("leaves out a row that would put one name in both namespaces", () => {
    expect(linkable([computed("var_id", { name: "plan" })])).toEqual(["score"]);
  });

  // The same name inside ONE namespace, which the cross-namespace rule above cannot see: both
  // derive the legacy variable `score`, and the save dies naming no field at all.
  test("leaves out a row that would duplicate a name inside its own namespace", () => {
    expect(linkable([computed("var_id", { name: "score" })])).toEqual(["plan"]);
  });

  // Grandfathering is per-save and reads the stored survey, exactly as the server's guard does: a
  // survey that already holds the clash keeps saving, so the row stays on offer.
  test("still offers a row whose clash the stored survey already holds", () => {
    const clash = [computed("var_id", { name: "plan" }), ingested("plan")];

    expect(linkable(clash, clash)).toEqual(["score"]);
  });
});

describe("isPromotableEmbeddedField", () => {
  const stored = ingested("plan", { id: "ed_1", name: "Plan", dataType: "number", defaultValue: 7 });

  test("promotes a local field whose stored row still says what the card shows", () => {
    expect(isPromotableEmbeddedField(stored, [stored])).toBe(true);
  });

  // Promote acts on the stored row, so a field edited since the last save would be filed under the
  // library key with its old definition.
  test("refuses a field the editor has changed since the save", () => {
    const renamed = { ...stored, field: { ...stored.field, name: "Plan tier" } };
    const relocked = { ...stored, field: { ...stored.field, locked: true } };

    expect(isPromotableEmbeddedField(renamed, [stored])).toBe(false);
    expect(isPromotableEmbeddedField(relocked, [stored])).toBe(false);
  });

  test("refuses a field the survey has never saved", () => {
    expect(isPromotableEmbeddedField(ingested("plan"), [])).toBe(false);
  });

  test("refuses a field that is already in the library", () => {
    const shared = toSharedEntry(sharedRow({ id: "ed_1" }), "plan");

    expect(isPromotableEmbeddedField(shared, [shared])).toBe(false);
  });
});

/**
 * The property the whole refactor rests on: what the card builds derives back into the legacy shape
 * the editor used to write by hand — the projection the read seam hands SDK bundles and API
 * consumers (ENG-2404). `enabled` has no storage of its own: it is on exactly when there is an
 * ingested field.
 */
describe("the legacy shape the server derives back from a card-built list", () => {
  test("round-trips a calculated and a passed-in field", () => {
    const fields = upsertEmbeddedField(
      [computed("cuid_var", { name: "score", dataType: "number", defaultValue: 5 })],
      ingested("source_page")
    );

    expect(toLegacyEmbeddedFields(linkedToDesiredEmbeddedFields(fields))).toEqual({
      variables: [{ id: "cuid_var", name: "score", type: "number", value: 5 }],
      hiddenFields: { enabled: true, fieldIds: ["source_page"] },
    });
  });

  // A shared computed field answers to its library key in the derived column, because a display label
  // like `Plan tier` is not a legal variable name.
  test("derives a linked library field under its key", () => {
    const fields = [toSharedEntry(sharedRow({ source: "computed" }), "cuid_var")];

    expect(toLegacyEmbeddedFields(linkedToDesiredEmbeddedFields(fields))).toEqual({
      variables: [{ id: "cuid_var", name: "plan_tier", type: "text", value: "" }],
      hiddenFields: { enabled: false, fieldIds: [] },
    });
  });

  test("turns `enabled` off when the last ingested field is removed", () => {
    const fields = removeEmbeddedField([ingested("source_page")], "ingested", "source_page");

    expect(toLegacyEmbeddedFields(linkedToDesiredEmbeddedFields(fields))).toEqual({
      variables: [],
      hiddenFields: { enabled: false, fieldIds: [] },
    });
  });
});

describe("isEmbeddedFieldNameTaken", () => {
  const taken = (name: string, otherFieldNames: string[]) =>
    isEmbeddedFieldNameTaken({ name, otherFieldNames });

  test("catches a repeat whatever its casing or padding", () => {
    // The pickers label a local field by its name and have nothing else to show beside it, so two
    // fields called `Plan tier` are two identical rows in recall and logic.
    expect(taken("Plan tier", ["plan TIER"])).toBe(true);
    expect(taken("  Plan tier  ", ["Plan tier"])).toBe(true);
  });

  test("leaves a name no other field holds alone", () => {
    expect(taken("Plan tier", ["Region", "Score"])).toBe(false);
  });

  test("says nothing about elements, which collide in the other namespace", () => {
    // A field may perfectly well be named after the question it describes; what it may not do is
    // take that question's id as its address, which `validateEmbeddedFieldDeclaredName` is for.
    expect(taken("What is your plan?", [])).toBe(false);
  });
});

describe("getEmbeddedFieldErrorMessage", () => {
  /** Returns the key and whatever was interpolated, so a test can assert both. */
  const spyT = () =>
    vi.fn((key: string, params?: Record<string, string>) =>
      JSON.stringify({ key, ...params })
    ) as unknown as TFunction;

  const message = (code: TValidateIdErrorCode, label: string, field = "") => {
    const t = spyT();
    return JSON.parse(getEmbeddedFieldErrorMessage({ code, field }, label, t)) as Record<string, string>;
  };

  test("rejects an unknown ID error when naming an embedded field", () => {
    expect(() => message("unsupported" as unknown as TValidateIdErrorCode, "Name")).toThrow(
      "Unhandled ID validation error"
    );
  });

  test("names the control the author is looking at, not the entity", () => {
    // The whole point: the shared `getValidateIdErrorMessage` phrases these as "{Variable,Hidden
    // field} ID …", which is what told an author naming a passed-in field that their ID could not
    // contain spaces. Same code, two controls, two sentences.
    expect(message(TValidateIdErrorCode.HasSpaces, "Key").label).toBe("Key");
    expect(message(TValidateIdErrorCode.HasSpaces, "Name").label).toBe("Name");
  });

  test("every code has a sentence of this card's own", () => {
    // A code falling through would render the key itself at the author, so pin all six.
    const keys = [
      TValidateIdErrorCode.Empty,
      TValidateIdErrorCode.Duplicate,
      TValidateIdErrorCode.Reserved,
      TValidateIdErrorCode.HasSpaces,
      TValidateIdErrorCode.InvalidChars,
      TValidateIdErrorCode.NotSafeIdentifier,
    ].map((code) => message(code, "Key").key);

    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key).toMatch(/^workspace\.embedded_data\./);
  });

  test("carries the refused spelling for a reserved name", () => {
    expect(message(TValidateIdErrorCode.Reserved, "Key", "country").field).toBe("country");
  });

  test("a taken address is answered without naming a control", () => {
    // It is the one refusal that is about the survey rather than about what was typed, so it reads
    // the same whichever control holds the declared name.
    expect(message(TValidateIdErrorCode.Duplicate, "Key")).toStrictEqual({
      key: "workspace.embedded_data.survey_field_address_taken",
    });
  });

  test("a duplicate the caller can name (a question's code) is said in the caller's words", () => {
    const named = "q2 is already used by How are you? in Block 1";
    expect(
      getEmbeddedFieldErrorMessage(
        { code: TValidateIdErrorCode.Duplicate, field: "q2" },
        "Key",
        spyT(),
        named
      )
    ).toBe(named);
    // Only a duplicate: any other refusal is about what was typed, not about who holds it.
    const other = getEmbeddedFieldErrorMessage(
      { code: TValidateIdErrorCode.HasSpaces, field: "q 2" },
      "Key",
      spyT(),
      named
    );
    expect(JSON.parse(other).key).toBe("workspace.embedded_data.field_error_no_spaces");
  });
});
