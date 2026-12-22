import { validSurvey } from "./__mocks__/reference-validation-fixtures";
import { describe, expect, test } from "vitest";
import { V3SurveyReferenceValidationError, validateV3SurveyReferences } from "./reference-validation";

describe("validateV3SurveyReferences", () => {
  test("a RESERVED operand is not validated against the catalog, on either side", () => {
    // Pinned rather than left to be inferred from the absence of an arm (ENG-2538's audit). A
    // reserved operand names a `RESERVED_FIELD_CATALOG` entry — a static list in code, not anything
    // declared on the survey — so there are no references to dangle against. Refusing an unknown one
    // would also contradict `ZDynamicReservedField`, which validates the name as non-empty only so a
    // survey authored against a newer catalog still round-trips through an older deployment.
    // Spread over the already-parsed fixture rather than re-parsed: `validSurvey` is schema OUTPUT,
    // whose translatable fields carry the internal `default` key the input schema refuses.
    const withReservedOperands = {
      ...validSurvey,
      blocks: [
        {
          ...validSurvey.blocks[0],
          logic: [
            {
              id: "cllog123456789012345678902",
              conditions: {
                id: "clgrp123456789012345678902",
                connector: "and",
                conditions: [
                  {
                    id: "clcon123456789012345678902",
                    leftOperand: { type: "reserved", value: "notInAnyCatalog" },
                    operator: "equals",
                    rightOperand: { type: "reserved", value: "alsoNotInAnyCatalog" },
                  },
                ],
              },
              actions: [
                {
                  id: "clact123456789012345678902",
                  objective: "jumpToEnding",
                  target: "clend123456789012345678901",
                },
              ],
            },
          ],
        },
      ],
    } as unknown as typeof validSurvey;

    // Asserted on the returned value, not with `.not.toThrow()`: this function returns a result and
    // never throws (`assertValidV3SurveyReferences` is the throwing wrapper), so the old form could
    // not fail even if every reserved operand were rejected.
    const result = validateV3SurveyReferences(withReservedOperands);

    expect(result.ok).toBe(true);
    expect(result.invalidParams).toStrictEqual([]);
  });

  test("accepts a survey with consistent stable identifiers", () => {
    expect(
      validateV3SurveyReferences({
        blocks: validSurvey.blocks,
        endings: validSurvey.endings,
        hiddenFields: validSurvey.hiddenFields,
        variables: validSurvey.variables,
      })
    ).toEqual({ ok: true, invalidParams: [] });
  });

  test("rejects duplicate block, ending, element, variable, and hidden field identifiers", () => {
    const survey = {
      ...validSurvey,
      hiddenFields: { enabled: true, fieldIds: ["account_id", "account_id"] },
      endings: [...validSurvey.endings, { ...validSurvey.endings[0] }],
      variables: [
        ...validSurvey.variables,
        {
          id: "clvar123456789012345678901",
          name: "score",
          type: "number" as const,
          value: 0,
        },
      ],
      blocks: [
        ...validSurvey.blocks,
        {
          ...validSurvey.blocks[0],
          elements: [{ ...validSurvey.blocks[0].elements[0] }],
        },
      ],
    };

    const result = validateV3SurveyReferences({
      blocks: survey.blocks,
      endings: survey.endings,
      hiddenFields: survey.hiddenFields,
      variables: survey.variables,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.invalidParams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "blocks.1.id" }),
          expect.objectContaining({ name: "endings.1.id" }),
          expect.objectContaining({ name: "blocks.1.elements.0.id" }),
          expect.objectContaining({ name: "variables.1.id" }),
          expect.objectContaining({ name: "hiddenFields.fieldIds.1" }),
          expect.objectContaining({
            name: "blocks.1.id",
            code: "duplicate_identifier",
            identifier: "clbk1234567890123456789012",
            referenceType: "block",
            firstUsedAt: "blocks.0.id",
          }),
        ])
      );
    }
  });

  test("rejects cross-namespace identifier collisions", () => {
    const result = validateV3SurveyReferences({
      blocks: validSurvey.blocks,
      endings: validSurvey.endings,
      hiddenFields: { enabled: true, fieldIds: ["account_id", "satisfaction"] },
      variables: [
        {
          id: "satisfaction",
          name: "account_id",
          type: "number",
          value: 0,
        },
      ],
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.invalidParams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "hiddenFields.fieldIds.1" }),
          expect.objectContaining({ name: "variables.0.id" }),
          expect.objectContaining({ name: "variables.0.name" }),
          expect.objectContaining({
            name: "hiddenFields.fieldIds.1",
            code: "duplicate_identifier",
            identifier: "satisfaction",
            referenceType: "hiddenField",
            conflictsWith: "blocks.0.elements.0.id",
          }),
        ])
      );
    }
  });

  test("reports dangling logic references with actionable paths", () => {
    const survey = {
      ...validSurvey,
      blocks: [
        {
          ...validSurvey.blocks[0],
          logicFallback: "clmiss12345678901234567890",
          logic: [
            {
              ...validSurvey.blocks[0].logic![0],
              actions: [
                {
                  ...validSurvey.blocks[0].logic![0].actions[0],
                  variableId: "clmiss12345678901234567890",
                },
                {
                  id: "cljmp123456789012345678901",
                  objective: "jumpToBlock" as const,
                  target: "clmiss12345678901234567890",
                },
              ],
            },
          ],
        },
      ],
    };

    const result = validateV3SurveyReferences({
      blocks: survey.blocks,
      endings: survey.endings,
      hiddenFields: survey.hiddenFields,
      variables: survey.variables,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.invalidParams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "blocks.0.logicFallback" }),
          expect.objectContaining({ name: "blocks.0.logic.0.actions.0.variableId" }),
          expect.objectContaining({ name: "blocks.0.logic.0.actions.1.target" }),
          expect.objectContaining({
            name: "blocks.0.logic.0.actions.0.variableId",
            code: "dangling_reference",
            missingId: "clmiss12345678901234567890",
            referenceType: "variable",
          }),
        ])
      );
    }
  });

  test("rejects logicFallback without logic before persistence", () => {
    const survey = {
      ...validSurvey,
      blocks: [
        {
          ...validSurvey.blocks[0],
          logic: undefined,
          logicFallback: validSurvey.endings[0].id,
        },
      ],
    };

    const result = validateV3SurveyReferences({
      blocks: survey.blocks,
      endings: survey.endings,
      hiddenFields: survey.hiddenFields,
      variables: survey.variables,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.invalidParams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "blocks.0.logicFallback",
            code: "invalid_reference",
            reason:
              "logicFallback requires at least one logic rule on the same block; omit logicFallback for normal sequential flow or add blocks[].logic",
            referenceType: "ending",
          }),
        ])
      );
    }
  });

  test("rejects logicFallback targeting the same block", () => {
    const survey = {
      ...validSurvey,
      blocks: [
        {
          ...validSurvey.blocks[0],
          logicFallback: validSurvey.blocks[0].id,
        },
      ],
    };

    const result = validateV3SurveyReferences({
      blocks: survey.blocks,
      endings: survey.endings,
      hiddenFields: survey.hiddenFields,
      variables: survey.variables,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.invalidParams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "blocks.0.logicFallback",
            code: "invalid_reference",
            reason: "logicFallback cannot target the same block",
          }),
        ])
      );
    }
  });

  test("reports dangling recall references with actionable paths", () => {
    const survey = {
      ...validSurvey,
      blocks: [
        {
          ...validSurvey.blocks[0],
          elements: [
            {
              ...validSurvey.blocks[0].elements[0],
              headline: {
                default: "Please explain #recall:missing_id/fallback:your answer#",
              },
            },
          ],
        },
      ],
    };

    const result = validateV3SurveyReferences({
      blocks: survey.blocks,
      endings: survey.endings,
      hiddenFields: survey.hiddenFields,
      variables: survey.variables,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.invalidParams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "blocks.0.elements.0.headline.default",
            reason: expect.stringContaining("missing_id"),
            code: "dangling_reference",
            missingId: "missing_id",
            referenceType: "recall",
          }),
        ])
      );
    }
  });

  test("reports a repeated dangling recall once per field, however often the token repeats (ENG-3384)", () => {
    // A single label can repeat a `#recall:` token as often as the 2 MB body allows; each repeat was its
    // own entry, so one field could fill the whole response.
    const survey = {
      ...validSurvey,
      blocks: [
        {
          ...validSurvey.blocks[0],
          elements: [
            {
              ...validSurvey.blocks[0].elements[0],
              headline: { default: "#recall:missing_id/fallback:x# ".repeat(10_000) },
            },
          ],
        },
      ],
    };

    const result = validateV3SurveyReferences({
      blocks: survey.blocks,
      endings: survey.endings,
      hiddenFields: survey.hiddenFields,
      variables: survey.variables,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.invalidParams).toEqual([
        expect.objectContaining({
          name: "blocks.0.elements.0.headline.default",
          missingId: "missing_id",
          referenceType: "recall",
        }),
      ]);
    }
  });

  test("returns every reference problem; the response-boundary error caps them at 50 (ENG-3384)", () => {
    const elements = Array.from({ length: 60 }, (_unused, index) => ({
      ...validSurvey.blocks[0].elements[0],
      id: `question_${index}`,
      headline: { default: `#recall:missing_${index}/fallback:x#` },
    }));
    // The fixture block's logic points at the element replaced here, so it goes too: the sixty recalls
    // have to be the only problems for the counts below to mean anything.
    const survey = {
      ...validSurvey,
      blocks: [{ ...validSurvey.blocks[0], elements, logic: undefined, logicFallback: undefined }],
    };

    const result = validateV3SurveyReferences({
      blocks: survey.blocks,
      endings: survey.endings,
      hiddenFields: survey.hiddenFields,
      variables: survey.variables,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      // Uncapped here on purpose: `getIntroducedIssues` diffs this list against the stored survey's, and
      // a capped pair would blame the stored survey for a new problem past the cap.
      expect(result.invalidParams).toHaveLength(60);

      const thrown = new V3SurveyReferenceValidationError(result.invalidParams);
      expect(thrown.invalidParams).toHaveLength(50);
      expect(thrown.invalidParams.at(-1)).toEqual({
        name: "survey",
        reason: "11 further problems with this survey were not reported; fix the ones above and retry",
      });
    }
  });

  test("reports dangling recall references in survey-level translatable fields", () => {
    const result = validateV3SurveyReferences({
      blocks: validSurvey.blocks,
      endings: validSurvey.endings,
      hiddenFields: validSurvey.hiddenFields,
      metadata: {
        title: {
          default: "Metadata #recall:missing_metadata_reference/fallback:value#",
        },
      },
      variables: validSurvey.variables,
      welcomeCard: {
        enabled: true,
        headline: {
          default: "Welcome #recall:missing_welcome_reference/fallback:there#",
        },
      },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.invalidParams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "welcomeCard.headline.default",
            reason: expect.stringContaining("missing_welcome_reference"),
          }),
          expect.objectContaining({
            name: "metadata.title.default",
            reason: expect.stringContaining("missing_metadata_reference"),
          }),
        ])
      );
    }
  });

  test("ignores recall-like strings in arbitrary metadata values", () => {
    const result = validateV3SurveyReferences({
      blocks: validSurvey.blocks,
      endings: validSurvey.endings,
      hiddenFields: validSurvey.hiddenFields,
      metadata: {
        cx_operation: "Enterprise #recall:external_context/fallback:context#",
      },
      variables: validSurvey.variables,
    });

    expect(result).toEqual({ ok: true, invalidParams: [] });
  });
});
