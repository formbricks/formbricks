import { desiredPlan, desiredScore, sharedDesired } from "./__mocks__/reconcile-setup";
import { describe, expect, test } from "vitest";
import {
  type TDesiredEmbeddedField,
  embeddedFieldsFromLegacyInput,
} from "@formbricks/types/embedded-data-mapping";
import { resolveDesiredEmbeddedFields } from "./reconcile";

describe("resolveDesiredEmbeddedFields", () => {
  const currentScore: TDesiredEmbeddedField = { ...desiredScore };
  const currentPlan: TDesiredEmbeddedField = { ...desiredPlan };
  const current = [currentScore, currentPlan];

  test("carries a group over untouched when the payload does not mention it", () => {
    // The whole reason this is a merge. `updateSurveyInternal` and the v3 patch both take partial
    // payloads, and a save that only renames the survey must not read as "delete every field".
    expect(resolveDesiredEmbeddedFields(current, {})).toEqual(current);
  });

  test("treats an explicitly empty list as a clear, not as an omission", () => {
    expect(resolveDesiredEmbeddedFields(current, { variables: [] })).toEqual([currentPlan]);
  });

  test("replaces only the group the payload carried", () => {
    const renamed = { ...desiredScore, name: "total_score" };
    const result = resolveDesiredEmbeddedFields(current, {
      variables: [{ id: renamed.storageKey, name: renamed.name, type: "number", value: 0 }],
    });

    expect(result).toEqual([renamed, currentPlan]);
  });

  test("a legacy variables write keeps a computed date, which the legacy shape has no word for, in place", () => {
    // A v1 PUT resends the derived variables, and a computed date (ENG-6935) is never among them.
    const signedUpAt: TDesiredEmbeddedField = {
      ...desiredScore,
      storageKey: "var_signed_up_at",
      name: "signed_up_at",
      dataType: "date",
      defaultValue: null,
    };
    const level: TDesiredEmbeddedField = { ...desiredScore, storageKey: "var_level", name: "level" };
    const stored = [currentScore, signedUpAt, level, currentPlan];
    const legacy = [currentScore, level].map(({ storageKey, name }) => ({
      id: storageKey,
      name,
      type: "number" as const,
      value: 0,
    }));

    expect(resolveDesiredEmbeddedFields(stored, { variables: legacy })).toEqual(stored);
    // Clearing the variables clears what the legacy shape can say, and nothing else.
    expect(resolveDesiredEmbeddedFields(stored, { variables: [] })).toEqual([signedUpAt, currentPlan]);
  });

  test("a legacy variables write keeps a computed true/false field in place (ENG-6973)", () => {
    const qualified: TDesiredEmbeddedField = {
      ...desiredScore,
      storageKey: "var_qualified",
      name: "qualified",
      dataType: "boolean",
      defaultValue: false,
    };
    const stored = [currentScore, qualified, currentPlan];
    const legacy = [
      { id: currentScore.storageKey, name: currentScore.name, type: "number" as const, value: 0 },
    ];

    expect(resolveDesiredEmbeddedFields(stored, { variables: legacy })).toEqual(stored);
  });

  test("the ingested group is independent of the computed one", () => {
    const result = resolveDesiredEmbeddedFields(current, {
      hiddenFields: { enabled: true, fieldIds: ["plan", "tier"] },
    });

    expect(result.map(({ storageKey }) => storageKey)).toEqual(["var_score", "plan", "tier"]);
  });

  test("an undefined value is an omission, not a clear", () => {
    // Load-bearing: every write seam spells both keys out and lets Prisma ignore the undefined ones,
    // so an `in` check would read as "the payload carried this" and wipe the rows.
    expect(resolveDesiredEmbeddedFields(current, { variables: undefined, hiddenFields: undefined })).toEqual(
      current
    );
  });

  test("keeps every computed field ahead of every ingested one, which is what order means", () => {
    const result = resolveDesiredEmbeddedFields([currentPlan, currentScore], {
      hiddenFields: { enabled: true, fieldIds: ["plan"] },
    });

    expect(result.map(({ source }) => source)).toEqual(["computed", "ingested"]);
  });

  describe("the embeddedFields carrier (ENG-3228)", () => {
    test("is the complete set for both sources, so the legacy keys beside it are ignored", () => {
      const typed = { ...desiredPlan, dataType: "number" as const, defaultValue: 3, locked: true };

      const result = resolveDesiredEmbeddedFields(current, {
        embeddedFields: [{ field: { ...typed, key: null }, link: { storageKey: typed.storageKey } }],
        // Both would each declare a field on the legacy path, and neither may reach the result.
        variables: [{ id: "var_other", name: "other", type: "text", value: "" }],
        hiddenFields: { enabled: true, fieldIds: ["legacy_only"] },
      });

      expect(result).toEqual([typed]);
    });

    test("an empty list clears every field, which the legacy keys can only do one source at a time", () => {
      expect(resolveDesiredEmbeddedFields(current, { embeddedFields: [] })).toEqual([]);
    });

    test("carries the shared link an entry names, so the survey keeps pointing at the library row", () => {
      const result = resolveDesiredEmbeddedFields([], {
        embeddedFields: [
          {
            field: { ...desiredPlan, id: "ed_shared", key: "plan_tier" },
            link: { storageKey: "plan_tier" },
          },
        ],
      });

      expect(result).toEqual([
        { ...desiredPlan, storageKey: "plan_tier", key: "plan_tier", embeddedDataId: "ed_shared" },
      ]);
    });

    test("round-trips the legacy branch for local fields", () => {
      // The property that lets both carriers coexist: sending a survey's legacy declarations as
      // `embeddedFields` has to describe exactly the fields the legacy keys describe, or a V2 save
      // that changed nothing would rewrite rows.
      const legacy = {
        variables: [{ id: "clx0000000000000000000v1", name: "score", type: "number" as const, value: 10 }],
        hiddenFields: { enabled: true, fieldIds: ["plan", "Brand-Name"] },
      };

      expect(
        resolveDesiredEmbeddedFields([], { embeddedFields: embeddedFieldsFromLegacyInput(legacy) })
      ).toEqual(resolveDesiredEmbeddedFields([], legacy));
    });
  });

  describe("what a legacy payload may not say (ENG-3228)", () => {
    const sharedPlan = sharedDesired(desiredPlan, "ed_shared", "plan");

    test("keeps a shared ingested link a hidden-fields payload resends", () => {
      // The v1 read-modify-write PUT. The columns cannot say "this is a library field", so resending
      // the name must keep the link rather than fork a private copy under the same address.
      expect(
        resolveDesiredEmbeddedFields([sharedPlan], { hiddenFields: { enabled: true, fieldIds: ["plan"] } })
      ).toEqual([sharedPlan]);
    });

    test("keeps a shared computed link a variables payload resends", () => {
      const sharedScore = sharedDesired(desiredScore, "ed_shared_score", "score");

      expect(
        resolveDesiredEmbeddedFields([sharedScore], {
          variables: [{ id: sharedScore.storageKey, name: "score", type: "number", value: 99 }],
        })
      ).toEqual([sharedScore]);
    });

    test("still drops a shared link the payload leaves out", () => {
      expect(
        resolveDesiredEmbeddedFields([sharedPlan], { hiddenFields: { enabled: true, fieldIds: [] } })
      ).toEqual([]);
    });

    test("keeps a lock, which the legacy columns have no carrier for", () => {
      const locked = { ...desiredPlan, locked: true };

      expect(
        resolveDesiredEmbeddedFields([locked], { hiddenFields: { enabled: true, fieldIds: ["plan"] } })
      ).toEqual([locked]);
    });

    test("keeps an ingested field's type and default, for the same reason", () => {
      const typed = { ...desiredPlan, dataType: "number" as const, defaultValue: 7 };

      expect(
        resolveDesiredEmbeddedFields([typed], { hiddenFields: { enabled: true, fieldIds: ["plan"] } })
      ).toEqual([typed]);
    });

    test("a variable still renames and retypes the local field it owns", () => {
      // The other half: what the columns CAN say still governs, or a v1 PUT would stop working.
      const result = resolveDesiredEmbeddedFields([desiredScore], {
        variables: [{ id: desiredScore.storageKey, name: "total", type: "text", value: "none" }],
      });

      expect(result).toEqual([{ ...desiredScore, name: "total", dataType: "string", defaultValue: "none" }]);
    });
  });
});
