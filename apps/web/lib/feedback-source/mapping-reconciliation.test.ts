import { OTHER_SURVEY_ID, SURVEY_ID, buildBlocks } from "./__mocks__/mapping-reconciliation-setup";
import { describe, expect, test } from "vitest";
import { logger } from "@formbricks/logger";
import { reconcileMappingsAgainstSurvey } from "./mapping-reconciliation";

const mapping = (elementId: string, hubFieldType: string, surveyId = SURVEY_ID) =>
  ({ surveyId, elementId, hubFieldType }) as Parameters<typeof reconcileMappingsAgainstSurvey>[0][number];

describe("reconcileMappingsAgainstSurvey", () => {
  test("returns an empty delta when the survey is unchanged", () => {
    const blocks = buildBlocks([
      { id: "el-text", type: "openText" },
      { id: "el-nps", type: "nps" },
    ]);

    expect(
      reconcileMappingsAgainstSurvey(
        [mapping("el-text", "text"), mapping("el-nps", "nps")],
        blocks,
        SURVEY_ID,
        "all"
      )
    ).toEqual({ toCreate: [], toDelete: [], toUpdate: [] });
  });

  test("deletes mappings for elements removed from the survey", () => {
    const blocks = buildBlocks([{ id: "el-text", type: "openText" }]);

    const result = reconcileMappingsAgainstSurvey(
      [mapping("el-text", "text"), mapping("el-gone", "rating")],
      blocks,
      SURVEY_ID,
      "specific"
    );

    expect(result.toDelete).toEqual(["el-gone"]);
    expect(result.toUpdate).toEqual([]);
  });

  test("updates hubFieldType when an element is retyped", () => {
    const blocks = buildBlocks([{ id: "el-q", type: "nps" }]);

    const result = reconcileMappingsAgainstSurvey([mapping("el-q", "text")], blocks, SURVEY_ID, "specific");

    expect(result.toUpdate).toEqual([{ elementId: "el-q", hubFieldType: "nps" }]);
    expect(result.toDelete).toEqual([]);
  });

  // Regression: getHubFieldTypeFromElementType is a bare index access declared as non-nullable, so
  // an unsupported type yields undefined. Treating that as "unchanged" left the row publishing under
  // a stale hubFieldType — for element types the product refuses to map at all (fileUpload holds
  // files, contactInfo/address hold PII).
  test.each([["fileUpload"], ["signature"], ["contactInfo"], ["address"], ["consent"], ["cta"], ["cal"]])(
    "deletes the mapping when an element is retyped to the unmappable type %s",
    (elementType) => {
      // A second, still-valid mapping keeps this out of the "would empty the survey" guard below,
      // so the assertion is about the retype and nothing else.
      const blocks = buildBlocks([
        { id: "el-q", type: elementType },
        { id: "el-keep", type: "openText" },
      ]);

      const result = reconcileMappingsAgainstSurvey(
        [mapping("el-q", "text"), mapping("el-keep", "text")],
        blocks,
        SURVEY_ID,
        "specific"
      );

      expect(result.toDelete).toEqual(["el-q"]);
      expect(result.toUpdate).toEqual([]);
      expect(result.toCreate).toEqual([]);
    }
  );

  describe("form fields", () => {
    const text = { id: "el-text", type: "openText" };
    const form = (...ids: string[]) => ({
      id: "form",
      type: "formFields",
      fields: ids.map((id) => ({ id })),
    });

    test("an `all` source does not start sending a form that was added", () => {
      const result = reconcileMappingsAgainstSurvey(
        [mapping("el-text", "text")],
        buildBlocks([text, form("company"), { id: "el-nps", type: "nps" }]),
        SURVEY_ID,
        "all"
      );
      expect(result.toCreate.map(({ elementId }) => elementId)).toEqual(["el-nps"]);
    });

    test("a picked field stays until it is deleted from the form", () => {
      const mapped = [mapping("el-text", "text"), mapping("form.company", "text")];
      const reconcile = (...ids: string[]) =>
        reconcileMappingsAgainstSurvey(mapped, buildBlocks([text, form(...ids)]), SURVEY_ID, "all");
      expect(reconcile("company", "seats")).toEqual({ toCreate: [], toDelete: [], toUpdate: [] });
      expect(reconcile("seats").toDelete).toEqual(["form.company"]);
    });
  });

  // The elementScope gate. A newly added question is indistinguishable from one the operator
  // deliberately excluded, so the answer comes from what they selected when the source was saved.
  describe("elementScope gate on newly added questions", () => {
    const blocks = buildBlocks([
      { id: "el-text", type: "openText" },
      { id: "el-new", type: "rating" },
    ]);

    test("maps a newly added supported element when the source tracks everything", () => {
      const result = reconcileMappingsAgainstSurvey([mapping("el-text", "text")], blocks, SURVEY_ID, "all");

      expect(result.toCreate).toEqual([{ elementId: "el-new", hubFieldType: "rating" }]);
      expect(result.toDelete).toEqual([]);
      expect(result.toUpdate).toEqual([]);
    });

    test("leaves it alone when the source tracks a curated subset", () => {
      const result = reconcileMappingsAgainstSurvey(
        [mapping("el-text", "text")],
        blocks,
        SURVEY_ID,
        "specific"
      );

      expect(result).toEqual({ toCreate: [], toDelete: [], toUpdate: [] });
    });

    test("never maps an added element whose type has no Hub field, even when tracking everything", () => {
      const result = reconcileMappingsAgainstSurvey(
        [mapping("el-text", "text")],
        buildBlocks([
          { id: "el-text", type: "openText" },
          { id: "el-upload", type: "fileUpload" },
        ]),
        SURVEY_ID,
        "all"
      );

      expect(result.toCreate).toEqual([]);
    });

    test("does not map a sibling survey's elements when tracking everything", () => {
      const result = reconcileMappingsAgainstSurvey(
        [mapping("el-text", "text"), mapping("el-new", "rating"), mapping("el-x", "nps", OTHER_SURVEY_ID)],
        blocks,
        SURVEY_ID,
        "all"
      );

      expect(result).toEqual({ toCreate: [], toDelete: [], toUpdate: [] });
    });
  });

  // Regression: a feedback source can map several surveys (the action schema takes an array of
  // {surveyId, elementIds}, and transform.ts filters by survey.id when publishing). Diffing the
  // source's full mapping list against one survey's blocks made every sibling survey's row look like
  // a removed element and deleted it.
  test("ignores mappings that belong to another survey of the same source", () => {
    const blocks = buildBlocks([{ id: "el-text", type: "openText" }]);

    const result = reconcileMappingsAgainstSurvey(
      [
        mapping("el-text", "text"),
        mapping("el-other-survey-q", "categorical", OTHER_SURVEY_ID),
        mapping("el-another", "nps", OTHER_SURVEY_ID),
      ],
      blocks,
      SURVEY_ID,
      "specific"
    );

    expect(result).toEqual({ toCreate: [], toDelete: [], toUpdate: [] });
  });

  test("reconciles this survey's rows while leaving a sibling survey's alone", () => {
    const blocks = buildBlocks([{ id: "el-text", type: "openText" }]);

    const result = reconcileMappingsAgainstSurvey(
      [
        mapping("el-text", "text"),
        mapping("el-gone", "rating"),
        mapping("el-sibling-gone", "nps", OTHER_SURVEY_ID),
      ],
      blocks,
      SURVEY_ID,
      "specific"
    );

    expect(result.toDelete).toEqual(["el-gone"]);
  });

  // A source with zero rows for its survey is unreachable through every other write path (both
  // action schemas require min(1)) and unrecoverable, because getFeedbackSourcesToReconcile matches on
  // `formbricksMappings: { some: { surveyId } }` — the source would never be found for this survey
  // again, so no later reconcile could heal it.
  // The guard below must never hold back a row whose element still EXISTS but was retyped to an
  // unmappable type. The publish path resolves such a row by element id, finds the answer and ships it
  // under the stale hubFieldType — a contactInfo answer is an array, so it lands in Hub as
  // `value_text: name, email, phone`. Holding it back to keep the source discoverable would trade a
  // recoverable inconvenience for an ongoing PII export.
  test.each([["contactInfo"], ["address"], ["fileUpload"]])(
    "deletes a lone mapping retyped to %s even though it empties the survey",
    (elementType) => {
      const result = reconcileMappingsAgainstSurvey(
        [mapping("el-only", "text")],
        buildBlocks([{ id: "el-only", type: elementType }]),
        SURVEY_ID,
        "specific"
      );

      expect(result.toDelete).toEqual(["el-only"]);
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ surveyId: SURVEY_ID }),
        expect.stringContaining("Removing every feedback-source mapping")
      );
    }
  );

  test("drops the leaking row but keeps the inert one when both would otherwise go", () => {
    // el-gone publishes nothing (its element is absent), el-retyped is actively leaking. Keeping the
    // inert row preserves the source's handle on this survey without exporting anything.
    const result = reconcileMappingsAgainstSurvey(
      [mapping("el-gone", "text"), mapping("el-retyped", "text")],
      buildBlocks([{ id: "el-retyped", type: "contactInfo" }]),
      SURVEY_ID,
      "specific"
    );

    expect(result.toDelete).toEqual(["el-retyped"]);
  });

  test("skips the delete when every mapped element is merely gone", () => {
    // Neither mapped id exists any more, so both rows are inert and safe to hold back.
    const blocks = buildBlocks([{ id: "el-unrelated", type: "openText" }]);

    const result = reconcileMappingsAgainstSurvey(
      [mapping("el-text", "text"), mapping("el-nps", "nps")],
      blocks,
      SURVEY_ID,
      "specific"
    );

    expect(result).toEqual({ toCreate: [], toDelete: [], toUpdate: [] });
    // debug, not warn: the condition is permanent and re-evaluated on every survey write.
    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({ surveyId: SURVEY_ID }),
      "Keeping inert feedback-source mappings: deleting them would leave this survey with none"
    );
  });

  test("still deletes stale mappings while at least one survives", () => {
    const blocks = buildBlocks([{ id: "el-keep", type: "openText" }]);

    const result = reconcileMappingsAgainstSurvey(
      [mapping("el-keep", "text"), mapping("el-gone-a", "nps"), mapping("el-gone-b", "rating")],
      blocks,
      SURVEY_ID,
      "specific"
    );

    expect(result.toDelete).toEqual(["el-gone-a", "el-gone-b"]);
  });

  test("treats an empty survey with no stored mappings as a no-op", () => {
    expect(reconcileMappingsAgainstSurvey([], [], SURVEY_ID, "all")).toEqual({
      toCreate: [],
      toDelete: [],
      toUpdate: [],
    });
  });

  test("returns a fresh delta each call so callers cannot alias a shared object", () => {
    const blocks = buildBlocks([{ id: "el-text", type: "openText" }]);
    const first = reconcileMappingsAgainstSurvey([mapping("el-text", "text")], blocks, SURVEY_ID, "specific");
    first.toDelete.push("mutated");

    const second = reconcileMappingsAgainstSurvey(
      [mapping("el-text", "text")],
      blocks,
      SURVEY_ID,
      "specific"
    );
    expect(second.toDelete).toEqual([]);
  });
});
