import { computed, ingested, sharedRow } from "./__mocks__/embedded-fields-fixtures";
import { describe, expect, test } from "vitest";
import { type TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import { ZSurveyVariable } from "@formbricks/types/surveys/types";
import { TValidateIdErrorCode } from "@formbricks/types/surveys/validation";
import {
  cloneSharedFieldToLocal,
  declaredEmbeddedFieldName,
  mintStorageKey,
  removeEmbeddedField,
  toSharedEntry,
  upsertEmbeddedField,
  validateEmbeddedFieldDeclaredName,
} from "./embedded-fields";

/** The legacy entry a computed field is derived into — the shape `ZSurveyVariable` judges. */
const toLegacyVariable = (storageKey: string) => ({
  id: storageKey,
  name: "plan_tier",
  type: "text" as const,
  value: "",
});

const storageKeys = (fields: readonly TLinkedEmbeddedField[]): string[] =>
  fields.map(({ link }) => link.storageKey);

describe("mintStorageKey", () => {
  // An ingested field is filled from `?name=`, so its address has to BE the name; a computed field is
  // addressed by the id its recall tokens carry, so its name stays free to be renamed.
  test("addresses an ingested field by its name", () => {
    expect(mintStorageKey("ingested", "plan")).toBe("plan");
  });

  test("mints a fresh id for a computed field", () => {
    const first = mintStorageKey("computed", "score");

    expect(first).not.toBe("score");
    expect(mintStorageKey("computed", "score")).not.toBe(first);
  });

  test("a computed field's id is a cuid2, which the legacy variables projection requires", () => {
    // Not cosmetic, and the reason the create form offers an ID input for a passed-in field only:
    // every read derives the rows into `survey.variables` (ENG-2404), and `ZSurveyVariable` pins each
    // entry's `id` to `z.cuid2()`. An author-written address would be refused on save with "Invalid
    // cuid2", pointing at no control.
    expect(() =>
      ZSurveyVariable.parse(toLegacyVariable(mintStorageKey("computed", "Plan tier")))
    ).not.toThrow();
    // The mutation this guards: hand the same column an author-written address and it is refused.
    expect(ZSurveyVariable.safeParse(toLegacyVariable("plan_tier"))).toMatchObject({
      success: false,
      error: { issues: [{ path: ["id"], format: "cuid2" }] },
    });
  });
});

describe("upsertEmbeddedField", () => {
  test("appends a field the survey does not have", () => {
    const result = upsertEmbeddedField([ingested("hidden")], computed("var_new", { name: "score" }));

    expect(storageKeys(result)).toEqual(["hidden", "var_new"]);
  });

  test("replaces in place rather than reordering", () => {
    const fields = [computed("one"), ingested("hidden"), computed("two")];

    const result = upsertEmbeddedField(fields, computed("one", { name: "renamed", dataType: "number" }));

    expect(storageKeys(result)).toEqual(["one", "hidden", "two"]);
    expect(result[0].field).toMatchObject({ name: "renamed", dataType: "number" });
  });

  // The address is unique per survey, but a malformed survey must not have a computed lookup answered
  // by an ingested field — the same pairing the reconcile identifies a field by.
  test("never matches a field of the other source at the same address", () => {
    const result = upsertEmbeddedField([ingested("shadow")], computed("shadow"));

    expect(result).toHaveLength(2);
    expect(result[0].field.source).toBe("ingested");
  });

  // Promote is expressed as an upsert of a differently-owned entry at the same address, so it has to
  // land as an edit in place rather than as a second row.
  test("carries an ownership change at the same address", () => {
    const result = upsertEmbeddedField(
      [ingested("plan", { id: "ed_1" })],
      toSharedEntry(sharedRow({ id: "ed_1" }), "plan")
    );

    expect(result).toHaveLength(1);
    expect(result[0].field).toMatchObject({ key: "plan_tier", id: "ed_1", name: "Plan tier" });
  });
});

describe("cloneSharedFieldToLocal", () => {
  const linked = [computed("var_id", { key: "plan_tier", id: "ed_1", name: "Plan tier" })];

  test("drops the library key and the row it named, keeping the definition and the address", () => {
    const [cloned] = cloneSharedFieldToLocal(linked, "computed", "var_id");

    expect(cloned.field).toEqual({
      key: null,
      name: "plan_tier",
      source: "computed",
      dataType: "string",
      defaultValue: "",
      locked: false,
    });
    expect(cloned.link.storageKey).toBe("var_id");
  });

  // The column a computed field is declared under moves with the ownership — the key while shared,
  // the name once local — so keeping the label would declare `Plan tier` as a variable name and the
  // survey could never be saved again.
  test("renames a cloned computed field to the key it drops", () => {
    const [cloned] = cloneSharedFieldToLocal(linked, "computed", "var_id");
    const declaredName = declaredEmbeddedFieldName(cloned);

    expect(
      validateEmbeddedFieldDeclaredName({
        declaredName,
        takenIds: [],
        otherDeclaredNames: [],
        previousDeclaredName: null,
      })
    ).toBeNull();
    expect(declaredName).toBe("plan_tier");
  });

  // An ingested field is declared by its storage key under either ownership, so nothing rides on its
  // label and the author keeps the one the library showed them.
  test("keeps a cloned ingested field's display name", () => {
    const linkedIngested = [ingested("plan_tier", { key: "plan_tier", id: "ed_1", name: "Plan tier" })];

    const [cloned] = cloneSharedFieldToLocal(linkedIngested, "ingested", "plan_tier");

    expect(cloned.field).toMatchObject({ key: null, name: "Plan tier" });
    expect(declaredEmbeddedFieldName(cloned)).toBe("plan_tier");
  });

  test("leaves a field the survey already owns alone", () => {
    const local = [computed("var_id", { id: "ed_1" })];

    expect(cloneSharedFieldToLocal(local, "computed", "var_id")).toEqual(local);
  });
});

describe("removeEmbeddedField", () => {
  test("drops only the addressed field", () => {
    const fields = [computed("one"), ingested("hidden"), computed("two")];

    expect(storageKeys(removeEmbeddedField(fields, "computed", "one"))).toEqual(["hidden", "two"]);
  });

  test("ignores a matching storage key of the other source", () => {
    expect(removeEmbeddedField([ingested("shadow")], "computed", "shadow")).toHaveLength(1);
  });

  test("is a no-op for a key the survey does not declare", () => {
    const fields = [computed("one")];

    expect(removeEmbeddedField(fields, "computed", "absent")).toEqual(fields);
  });
});

describe("declaredEmbeddedFieldName", () => {
  test("names a computed field by its name, and a shared one by its library key", () => {
    expect(declaredEmbeddedFieldName(computed("var_id", { name: "score" }))).toBe("score");
    expect(declaredEmbeddedFieldName(computed("var_id", { name: "Plan tier", key: "plan_tier" }))).toBe(
      "plan_tier"
    );
  });

  // An ingested field's value arrives under its storage key, which is what recall and logic address —
  // renaming the label does not move it.
  test("names an ingested field by its address", () => {
    expect(declaredEmbeddedFieldName(ingested("utm_source", { name: "Campaign source" }))).toBe("utm_source");
  });
});

describe("validateEmbeddedFieldDeclaredName", () => {
  const check = (
    declaredName: string,
    overrides: Partial<Parameters<typeof validateEmbeddedFieldDeclaredName>[0]> = {}
  ) =>
    validateEmbeddedFieldDeclaredName({
      declaredName,
      takenIds: [],
      otherDeclaredNames: [],
      previousDeclaredName: null,
      ...overrides,
    });

  test("accepts a safe identifier nothing else has taken", () => {
    expect(check("plan_tier")).toBeNull();
  });

  // The rules moved off the display name and onto the address, which is what actually has to be an
  // identifier: a URL parameter spells it, and so does a recall token.
  test("judges the address, leaving the display name free", () => {
    expect(check("plan_tier", { otherDeclaredNames: ["Plan Tier"] })).toBeNull();
  });

  // The whole point of delegating to `validateId`'s strict branch: `country` is lowercase with no
  // separators, so only the reserved list refuses it — and the server refuses it for the same reason.
  test("refuses an auto-captured field's address, in any casing", () => {
    expect(check("country")).toEqual({ code: TValidateIdErrorCode.Reserved, field: "country" });
    expect(check("Country")).toEqual({ code: TValidateIdErrorCode.Reserved, field: "Country" });
  });

  test("refuses an address that is not a safe identifier", () => {
    expect(check("Plan Tier")?.code).toBe(TValidateIdErrorCode.HasSpaces);
    expect(check("PlanTier")?.code).toBe(TValidateIdErrorCode.NotSafeIdentifier);
    expect(check("")?.code).toBe(TValidateIdErrorCode.Empty);
  });

  test("refuses an address another field or an element already answers to", () => {
    expect(check("score", { otherDeclaredNames: ["score"] })?.code).toBe(TValidateIdErrorCode.Duplicate);
    expect(check("q1", { takenIds: ["q1"] })?.code).toBe(TValidateIdErrorCode.Duplicate);
  });

  // The editor's half of the server's grandfather rule: a survey that already declares `country` has
  // to stay editable, or its author could never change the field's type or default.
  test("leaves an unchanged address alone, whatever it is", () => {
    expect(check("country", { previousDeclaredName: "country" })).toBeNull();
    expect(check("Country", { previousDeclaredName: "country" })).toBeNull();
  });
});
