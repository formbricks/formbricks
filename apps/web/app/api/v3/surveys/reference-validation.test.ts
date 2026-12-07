import { describe, expect, test } from "vitest";
import {
  V3SurveyReferenceValidationError,
  getV3SurveyIntroducedPrecedenceInvalidParams,
  getV3SurveyPrecedenceInvalidParams,
  validateV3SurveyReferences,
} from "./reference-validation";
import { ZV3CreateSurveyBody } from "./schemas";

const validSurvey = ZV3CreateSurveyBody.parse({
  workspaceId: "clxx1234567890123456789012",
  name: "Product Feedback",
  hiddenFields: {
    enabled: true,
    fieldIds: ["account_id"],
  },
  variables: [
    {
      id: "clvar123456789012345678901",
      name: "score",
      type: "number",
      value: 0,
    },
  ],
  endings: [
    {
      id: "clend123456789012345678901",
      type: "endScreen",
      headline: { "en-US": "Thanks" },
    },
  ],
  blocks: [
    {
      id: "clbk1234567890123456789012",
      name: "Main Block",
      logicFallback: "clend123456789012345678901",
      elements: [
        {
          id: "satisfaction",
          type: "openText",
          headline: { "en-US": "What should we improve?" },
          required: true,
        },
      ],
      logic: [
        {
          id: "cllog123456789012345678901",
          conditions: {
            id: "clgrp123456789012345678901",
            connector: "and",
            conditions: [
              {
                id: "clcon123456789012345678901",
                leftOperand: { type: "element", value: "satisfaction" },
                operator: "isSubmitted",
              },
            ],
          },
          actions: [
            {
              id: "clact123456789012345678901",
              objective: "calculate",
              variableId: "clvar123456789012345678901",
              operator: "add",
              value: { type: "static", value: 1 },
            },
          ],
        },
      ],
    },
  ],
});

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

describe("ordering rules (ENG-3069)", () => {
  const twoBlockSurvey = (overrides: Record<string, unknown> = {}) =>
    ZV3CreateSurveyBody.parse({
      workspaceId: "clxx1234567890123456789012",
      name: "Ordered",
      hiddenFields: { enabled: true, fieldIds: ["account_id"] },
      variables: [],
      endings: [{ id: "clend12345678901234567890", type: "endScreen", headline: { "en-US": "Thanks" } }],
      blocks: [
        {
          id: "clbk1111111111111111111111",
          name: "First",
          elements: [{ id: "first_q", type: "openText", headline: { "en-US": "One" }, required: false }],
        },
        {
          id: "clbk2222222222222222222222",
          name: "Second",
          elements: [{ id: "second_q", type: "openText", headline: { "en-US": "Two" }, required: false }],
        },
      ],
      ...overrides,
    });

  const refInput = (survey: ReturnType<typeof twoBlockSurvey>) => ({
    blocks: survey.blocks,
    endings: survey.endings,
    hiddenFields: survey.hiddenFields,
    metadata: survey.metadata,
    variables: survey.variables,
    welcomeCard: survey.welcomeCard,
  });

  const withHeadline = (blockIndex: number, headline: string) => {
    const survey = twoBlockSurvey();
    survey.blocks[blockIndex].elements[0].headline = { "en-US": headline };
    return survey;
  };

  test("flags a recall of an element in a later block", () => {
    const params = getV3SurveyPrecedenceInvalidParams(
      refInput(withHeadline(0, "Hi #recall:second_q/fallback:friend#"))
    );

    expect(params).toEqual([
      expect.objectContaining({
        name: "blocks.0.elements.0.headline.en-US",
        code: "misordered_reference",
        identifier: "second_q",
        referenceType: "recall",
      }),
    ]);
  });

  test("allows a recall of an earlier element, and never flags hidden fields", () => {
    expect(
      getV3SurveyPrecedenceInvalidParams(refInput(withHeadline(1, "Hi #recall:first_q/fallback:x#")))
    ).toEqual([]);
    expect(
      getV3SurveyPrecedenceInvalidParams(refInput(withHeadline(0, "Hi #recall:account_id/fallback:x#")))
    ).toEqual([]);
  });

  test("flags an element recall in the welcome card, where no answer exists yet", () => {
    const survey = twoBlockSurvey({
      welcomeCard: { enabled: true, headline: { "en-US": "Hi #recall:first_q/fallback:x#" } },
    });

    expect(getV3SurveyPrecedenceInvalidParams(refInput(survey))[0]).toMatchObject({
      // The create schema normalizes the locale-keyed map to the internal default key.
      name: "welcomeCard.headline.default",
      code: "misordered_reference",
    });
  });

  test("never flags a recall in an ending, which comes after everything", () => {
    const survey = twoBlockSurvey();
    (survey.endings[0] as Record<string, unknown>).headline = {
      "en-US": "Bye #recall:second_q/fallback:x#",
    };

    expect(getV3SurveyPrecedenceInvalidParams(refInput(survey))).toEqual([]);
  });

  test("flags a condition whose element operand is in a later block, but not the same block", () => {
    const later = twoBlockSurvey();
    later.blocks[0].logic = [
      {
        id: "cllogic11111111111111111",
        conditions: {
          id: "clcond11111111111111111",
          connector: "and",
          conditions: [
            {
              id: "clcond22222222222222222",
              leftOperand: { type: "element", value: "second_q" },
              operator: "isSubmitted",
            },
          ],
        },
        actions: [],
      },
    ] as never;

    expect(getV3SurveyPrecedenceInvalidParams(refInput(later))[0]).toMatchObject({
      code: "misordered_reference",
      identifier: "second_q",
      referenceType: "element",
    });

    const sameBlock = twoBlockSurvey();
    sameBlock.blocks[0].logic = [
      {
        id: "cllogic11111111111111111",
        conditions: {
          id: "clcond11111111111111111",
          connector: "and",
          conditions: [
            {
              id: "clcond22222222222222222",
              leftOperand: { type: "element", value: "first_q" },
              operator: "isSubmitted",
            },
          ],
        },
        actions: [],
      },
    ] as never;

    expect(getV3SurveyPrecedenceInvalidParams(refInput(sameBlock))).toEqual([]);
  });

  test("requireAnswer must target a later block: same block and earlier block are both flagged", () => {
    const withRequireAnswer = (blockIndex: number, target: string) => {
      const survey = twoBlockSurvey();
      survey.blocks[blockIndex].logic = [
        {
          id: "cllogic11111111111111111",
          conditions: {
            id: "clcond11111111111111111",
            connector: "and",
            conditions: [
              {
                id: "clcond22222222222222222",
                leftOperand: { type: "element", value: survey.blocks[blockIndex].elements[0].id },
                operator: "isSubmitted",
              },
            ],
          },
          actions: [{ id: "clact111111111111111111", objective: "requireAnswer", target }],
        },
      ] as never;
      return survey;
    };

    // Later block: the only legal shape (mirrors validateBlockActions).
    expect(getV3SurveyPrecedenceInvalidParams(refInput(withRequireAnswer(0, "second_q")))).toEqual([]);

    // Same block.
    expect(getV3SurveyPrecedenceInvalidParams(refInput(withRequireAnswer(0, "first_q")))).toEqual([
      expect.objectContaining({
        name: "blocks.0.logic.0.actions.0.target",
        code: "misordered_reference",
        identifier: "first_q",
        referenceType: "element",
        reason: expect.stringContaining("same block"),
      }),
    ]);

    // Earlier block.
    expect(getV3SurveyPrecedenceInvalidParams(refInput(withRequireAnswer(1, "first_q")))).toEqual([
      expect.objectContaining({
        name: "blocks.1.logic.0.actions.0.target",
        code: "misordered_reference",
        identifier: "first_q",
        reason: expect.stringContaining("earlier block"),
      }),
    ]);
  });

  test("block-level labels render with the block, so they may only recall earlier blocks", () => {
    const survey = twoBlockSurvey();
    survey.blocks[0].name = "Section about #recall:second_q/fallback:x#";
    (survey.blocks[1] as Record<string, unknown>).buttonLabel = {
      "en-US": "Next after #recall:first_q/fallback:x#",
    };

    // Block 0's label recalls block 1 — forwards. Block 1's label recalls block 0 — fine.
    expect(getV3SurveyPrecedenceInvalidParams(refInput(survey))).toEqual([
      expect.objectContaining({
        name: "blocks.0.name",
        code: "misordered_reference",
        identifier: "second_q",
        referenceType: "recall",
      }),
    ]);
  });

  test("flags an element recall in metadata, which renders before any block", () => {
    const survey = twoBlockSurvey({
      metadata: { title: { "en-US": "Survey about #recall:first_q/fallback:x#" } },
    });

    expect(getV3SurveyPrecedenceInvalidParams(refInput(survey))).toEqual([
      expect.objectContaining({
        name: "metadata.title.default",
        code: "misordered_reference",
        identifier: "first_q",
        reason: expect.stringContaining("no element has been answered yet"),
      }),
    ]);
  });

  test("reports one violation per reference, however many times the token repeats", () => {
    // A field can carry the same forward recall any number of times. Reporting it per occurrence would
    // let a request turn a ~30-byte token into a ~150-byte invalid_param, repeated — the same
    // amplification class ENG-1652 bounds elsewhere. Same key, one report.
    const repeated = "#recall:second_q/fallback:x# ".repeat(200);

    const params = getV3SurveyPrecedenceInvalidParams(refInput(withHeadline(0, repeated)));

    expect(params).toHaveLength(1);
    expect(params[0]).toMatchObject({ code: "misordered_reference", identifier: "second_q" });
  });

  test("keeps jumping backwards legal", () => {
    const survey = twoBlockSurvey();
    survey.blocks[1].logic = [
      {
        id: "cllogic11111111111111111",
        conditions: {
          id: "clcond11111111111111111",
          connector: "and",
          conditions: [
            {
              id: "clcond22222222222222222",
              leftOperand: { type: "element", value: "second_q" },
              operator: "isSubmitted",
            },
          ],
        },
        actions: [
          { id: "clact111111111111111111", objective: "jumpToBlock", target: "clbk1111111111111111111111" },
        ],
      },
    ] as never;

    expect(getV3SurveyPrecedenceInvalidParams(refInput(survey))).toEqual([]);
  });

  test("reports only what a change introduces, and survives a reorder shifting indices", () => {
    // The whole reason this is a delta: a survey that already recalls forwards must stay patchable,
    // including by a patch that never touches the offending block.
    const broken = withHeadline(0, "Hi #recall:second_q/fallback:x#");

    expect(getV3SurveyIntroducedPrecedenceInvalidParams(refInput(broken), refInput(broken))).toEqual([]);

    // Three blocks, because the violation has to *survive* the reorder for this to prove anything.
    // Recall sits in block 0 and points at block 2; swapping blocks 1 and 2 keeps it pointing
    // forwards while moving the target from `blocks.2` to `blocks.1`. A two-block reverse would make
    // the recall point backwards instead, leaving zero violations and an empty delta no matter how
    // the keys are built — which would pass even if index-based keys came back.
    const threeBlocks = () =>
      twoBlockSurvey({
        blocks: [
          {
            id: "clbk1111111111111111111111",
            name: "First",
            elements: [
              {
                id: "first_q",
                type: "openText",
                headline: { "en-US": "Hi #recall:third_q/fallback:x#" },
                required: false,
              },
            ],
          },
          {
            id: "clbk2222222222222222222222",
            name: "Second",
            elements: [{ id: "second_q", type: "openText", headline: { "en-US": "Two" }, required: false }],
          },
          {
            id: "clbk3333333333333333333333",
            name: "Third",
            elements: [{ id: "third_q", type: "openText", headline: { "en-US": "Three" }, required: false }],
          },
        ],
      });

    const baseline = threeBlocks();
    const shifted = threeBlocks();
    [shifted.blocks[1], shifted.blocks[2]] = [shifted.blocks[2], shifted.blocks[1]];

    // The same violation exists on both sides, at different indices.
    expect(getV3SurveyPrecedenceInvalidParams(refInput(baseline))).toHaveLength(1);
    expect(getV3SurveyPrecedenceInvalidParams(refInput(shifted))).toHaveLength(1);
    // Empty only because the violation key carries no array index.
    expect(getV3SurveyIntroducedPrecedenceInvalidParams(refInput(baseline), refInput(shifted))).toEqual([]);

    const newlyBroken = withHeadline(0, "Hi #recall:second_q/fallback:x#");
    expect(
      getV3SurveyIntroducedPrecedenceInvalidParams(refInput(twoBlockSurvey()), refInput(newlyBroken))
    ).toEqual([expect.objectContaining({ code: "misordered_reference", identifier: "second_q" })]);
  });

  test("survives an insert before the recalling block, which shifts the source index too", () => {
    // The test above moves only the target. A key that still carried the *source* path would pass it and
    // yet report this survey — a stored forward recall whose block just moved down one — as newly broken,
    // bricking exactly the survey the delta exists to keep editable.
    const baseline = withHeadline(0, "Hi #recall:second_q/fallback:x#");
    const shifted = twoBlockSurvey({
      blocks: [
        {
          id: "clbk0000000000000000000000",
          name: "Inserted",
          elements: [{ id: "new_q", type: "openText", headline: { "en-US": "New" }, required: false }],
        },
        {
          id: "clbk1111111111111111111111",
          name: "First",
          elements: [
            {
              id: "first_q",
              type: "openText",
              headline: { "en-US": "Hi #recall:second_q/fallback:x#" },
              required: false,
            },
          ],
        },
        {
          id: "clbk2222222222222222222222",
          name: "Second",
          elements: [{ id: "second_q", type: "openText", headline: { "en-US": "Two" }, required: false }],
        },
      ],
    });

    expect(getV3SurveyPrecedenceInvalidParams(refInput(shifted))).toHaveLength(1);
    expect(getV3SurveyIntroducedPrecedenceInvalidParams(refInput(baseline), refInput(shifted))).toEqual([]);
  });

  describe("show-if (ENG-6931)", () => {
    const submitted = (elementId: string) => ({
      id: "clshowifgroup00000000001",
      connector: "and" as const,
      conditions: [
        {
          id: "clshowifcond000000000001",
          leftOperand: { type: "element" as const, value: elementId },
          operator: "isSubmitted" as const,
        },
      ],
    });

    // Block 0: first_q, Block 1: second_q then a follow-up below it.
    const withShowIf = (patch: (survey: ReturnType<typeof twoBlockSurvey>) => void) => {
      const survey = twoBlockSurvey();
      survey.blocks[1].elements.push({
        id: "follow_up",
        type: "openText",
        headline: { default: "Why?" },
        required: false,
      } as never);
      patch(survey);
      return survey;
    };

    test("a block's show-if may use an earlier block, not its own", () => {
      expect(
        getV3SurveyPrecedenceInvalidParams(
          refInput(withShowIf((survey) => (survey.blocks[1].showIf = submitted("first_q"))))
        )
      ).toEqual([]);

      expect(
        getV3SurveyPrecedenceInvalidParams(
          refInput(withShowIf((survey) => (survey.blocks[1].showIf = submitted("second_q"))))
        )
      ).toEqual([
        expect.objectContaining({
          name: "blocks.1.showIf.conditions.0.leftOperand.value",
          code: "misordered_reference",
          identifier: "second_q",
          referenceType: "element",
        }),
      ]);
    });

    test("an element's show-if may use the element above it, not itself or one below or later", () => {
      const params = (elementPatch: (survey: ReturnType<typeof twoBlockSurvey>) => void) =>
        getV3SurveyPrecedenceInvalidParams(refInput(withShowIf(elementPatch)));

      expect(params((survey) => (survey.blocks[1].elements[1].showIf = submitted("second_q")))).toEqual([]);
      expect(params((survey) => (survey.blocks[1].elements[1].showIf = submitted("follow_up")))).toEqual([
        expect.objectContaining({ name: "blocks.1.elements.1.showIf.conditions.0.leftOperand.value" }),
      ]);
      expect(params((survey) => (survey.blocks[1].elements[0].showIf = submitted("follow_up")))).toEqual([
        expect.objectContaining({ name: "blocks.1.elements.0.showIf.conditions.0.leftOperand.value" }),
      ]);
      expect(params((survey) => (survey.blocks[0].elements[0].showIf = submitted("second_q")))).toEqual([
        expect.objectContaining({ name: "blocks.0.elements.0.showIf.conditions.0.leftOperand.value" }),
      ]);
    });

    test("an element used as the right operand is checked too", () => {
      const survey = withShowIf((draft) => {
        draft.blocks[1].elements[0].showIf = {
          id: "clshowifgroup00000000001",
          connector: "and",
          conditions: [
            {
              id: "clshowifcond000000000001",
              leftOperand: { type: "hiddenField", value: "account_id" },
              operator: "equals",
              rightOperand: { type: "element", value: "follow_up" },
            },
          ],
        };
      });

      expect(getV3SurveyPrecedenceInvalidParams(refInput(survey))).toEqual([
        expect.objectContaining({ name: "blocks.1.elements.0.showIf.conditions.0.rightOperand.value" }),
      ]);
    });

    describe("on options, rows and columns (ENG-6937)", () => {
      // The follow-up becomes a multi select and a matrix is added below it, on block 1.
      const withOptions = (patch: (survey: ReturnType<typeof twoBlockSurvey>) => void) =>
        withShowIf((survey) => {
          survey.blocks[1].elements[1] = {
            id: "follow_up",
            type: "multipleChoiceMulti",
            headline: { default: "Which?" },
            required: false,
            choices: [
              { id: "a", label: { default: "A" } },
              { id: "b", label: { default: "B" } },
            ],
          } as never;
          survey.blocks[1].elements.push({
            id: "grid",
            type: "matrix",
            headline: { default: "Rate" },
            required: false,
            rows: [{ id: "r1", label: { default: "R1" } }],
            columns: [{ id: "c1", label: { default: "C1" } }],
          } as never);
          patch(survey);
        });
      const optionsOf = (survey: ReturnType<typeof twoBlockSurvey>, elementIdx: number, key = "choices") =>
        (survey.blocks[1].elements[elementIdx] as unknown as Record<string, { showIf?: unknown }[]>)[key];

      test("an option's show-if may use what its question's may: not its own question or one below", () => {
        const params = (patch: (survey: ReturnType<typeof twoBlockSurvey>) => void) =>
          getV3SurveyPrecedenceInvalidParams(refInput(withOptions(patch)));

        expect(params((survey) => (optionsOf(survey, 1)[0].showIf = submitted("second_q")))).toEqual([]);
        expect(params((survey) => (optionsOf(survey, 1)[1].showIf = submitted("follow_up")))).toEqual([
          expect.objectContaining({
            name: "blocks.1.elements.1.choices.1.showIf.conditions.0.leftOperand.value",
            code: "misordered_reference",
          }),
        ]);
        expect(params((survey) => (optionsOf(survey, 2, "rows")[0].showIf = submitted("grid")))).toEqual([
          expect.objectContaining({
            name: "blocks.1.elements.2.rows.0.showIf.conditions.0.leftOperand.value",
          }),
        ]);
        expect(params((survey) => (optionsOf(survey, 1)[0].showIf = submitted("grid")))).toEqual([
          expect.objectContaining({
            name: "blocks.1.elements.1.choices.0.showIf.conditions.0.leftOperand.value",
          }),
        ]);
      });

      test("a column's show-if naming an element that doesn't exist is a dangling reference", () => {
        const survey = withOptions((draft) => {
          optionsOf(draft, 2, "columns")[0].showIf = submitted("gone_q");
        });

        expect(validateV3SurveyReferences(refInput(survey)).invalidParams).toEqual([
          expect.objectContaining({
            name: "blocks.1.elements.2.columns.0.showIf.conditions.0.leftOperand.value",
            code: "dangling_reference",
            missingId: "gone_q",
          }),
        ]);
      });
    });

    test("a show-if naming an element that doesn't exist is a dangling reference", () => {
      const survey = withShowIf((draft) => {
        draft.blocks[1].showIf = submitted("gone_q");
        draft.blocks[1].elements[1].showIf = submitted("also_gone");
      });

      const result = validateV3SurveyReferences(refInput(survey));

      expect(result.invalidParams).toEqual([
        expect.objectContaining({
          name: "blocks.1.showIf.conditions.0.leftOperand.value",
          code: "dangling_reference",
          missingId: "gone_q",
        }),
        expect.objectContaining({
          name: "blocks.1.elements.1.showIf.conditions.0.leftOperand.value",
          code: "dangling_reference",
          missingId: "also_gone",
        }),
      ]);
    });
  });

  describe("copied options (ENG-6938)", () => {
    const choices = [
      { id: "a", label: { default: "A" } },
      { id: "b", label: { default: "B" } },
    ];
    // Block 0: first_q, then `brands` (multi select). Block 1: second_q, then `fav` (single select)
    // and `poster` (picture selection).
    const withCopies = (patch: (elements: Record<string, unknown>[]) => void) => {
      const survey = twoBlockSurvey();
      survey.blocks[0].elements.push({
        id: "brands",
        type: "multipleChoiceMulti",
        headline: { default: "Brands" },
        required: false,
        choices,
      } as never);
      survey.blocks[1].elements.push(
        {
          id: "fav",
          type: "multipleChoiceSingle",
          headline: { default: "Favourite" },
          required: false,
          choices,
        } as never,
        {
          id: "poster",
          type: "pictureSelection",
          headline: { default: "Poster" },
          required: false,
          choices: [
            { id: "p1", imageUrl: "https://example.com/1.png" },
            { id: "p2", imageUrl: "https://example.com/2.png" },
          ],
        } as never
      );
      patch(survey.blocks.flatMap((block) => block.elements));
      return survey;
    };
    // Flat order: first_q, brands, second_q, fav, poster.
    const FAV = 3;
    const POSTER = 4;

    test("an earlier source of the same kind is accepted", () => {
      const survey = withCopies((elements) => (elements[FAV].optionsCopiedFrom = "brands"));

      expect(validateV3SurveyReferences(refInput(survey)).invalidParams).toEqual([]);
      expect(getV3SurveyPrecedenceInvalidParams(refInput(survey))).toEqual([]);
    });

    test("a source that doesn't exist is a dangling reference", () => {
      const survey = withCopies((elements) => (elements[FAV].optionsCopiedFrom = "gone_q"));

      expect(validateV3SurveyReferences(refInput(survey)).invalidParams).toEqual([
        expect.objectContaining({
          name: "blocks.1.elements.1.optionsCopiedFrom",
          code: "dangling_reference",
          referenceType: "element",
          missingId: "gone_q",
        }),
      ]);
    });

    test("a source below the question is misordered, and only a new one is reported on PATCH", () => {
      const baseline = withCopies(() => {});
      const survey = withCopies((elements) => (elements[1].optionsCopiedFrom = "fav"));

      const expected = [
        expect.objectContaining({
          name: "blocks.0.elements.1.optionsCopiedFrom",
          code: "misordered_reference",
          identifier: "fav",
          referenceType: "element",
        }),
      ];
      expect(getV3SurveyPrecedenceInvalidParams(refInput(survey))).toEqual(expected);
      expect(getV3SurveyIntroducedPrecedenceInvalidParams(refInput(baseline), refInput(survey))).toEqual(
        expected
      );
      expect(getV3SurveyIntroducedPrecedenceInvalidParams(refInput(survey), refInput(survey))).toEqual([]);
    });

    test("a source of another kind, or with no options, is an invalid reference", () => {
      const survey = withCopies((elements) => {
        elements[FAV].optionsCopiedFrom = "second_q";
        elements[POSTER].optionsCopiedFrom = "brands";
      });

      expect(validateV3SurveyReferences(refInput(survey)).invalidParams).toEqual([
        expect.objectContaining({
          name: "blocks.1.elements.1.optionsCopiedFrom",
          code: "invalid_reference",
          identifier: "second_q",
        }),
        expect.objectContaining({
          name: "blocks.1.elements.2.optionsCopiedFrom",
          code: "invalid_reference",
          identifier: "brands",
        }),
      ]);
    });
  });
  describe("piped Other text (ENG-7427)", () => {
    const choices = [
      { id: "a", label: { default: "A" } },
      { id: "other", label: { default: "Other" } },
    ];
    // Block 0: first_q, then `brands` (multi select with Other). Block 1: second_q, then `fav`
    // (single select with Other).
    const withPiping = (patch: (elements: Record<string, unknown>[]) => void) => {
      const survey = twoBlockSurvey();
      survey.blocks[0].elements.push({
        id: "brands",
        type: "multipleChoiceMulti",
        headline: { default: "Brands" },
        required: false,
        choices,
      } as never);
      survey.blocks[1].elements.push({
        id: "fav",
        type: "multipleChoiceSingle",
        headline: { default: "Favourite" },
        required: false,
        choices,
      } as never);
      patch(survey.blocks.flatMap((block) => block.elements));
      return survey;
    };
    // Flat order: first_q, brands, second_q, fav.
    const BRANDS = 1;
    const FAV = 3;

    test("an earlier source with an Other option is accepted", () => {
      const survey = withPiping((elements) => (elements[FAV].otherTextFrom = "brands"));

      expect(validateV3SurveyReferences(refInput(survey)).invalidParams).toEqual([]);
      expect(getV3SurveyPrecedenceInvalidParams(refInput(survey))).toEqual([]);
    });

    test("a missing source is dangling; a source without Other or of another type is invalid", () => {
      const missing = withPiping((elements) => (elements[FAV].otherTextFrom = "gone_q"));
      expect(validateV3SurveyReferences(refInput(missing)).invalidParams).toEqual([
        expect.objectContaining({
          name: "blocks.1.elements.1.otherTextFrom",
          code: "dangling_reference",
          missingId: "gone_q",
        }),
      ]);

      const wrong = withPiping((elements) => {
        elements[FAV].otherTextFrom = "second_q";
      });
      const noOther = withPiping((elements) => {
        elements[BRANDS].choices = [{ id: "a", label: { default: "A" } }];
        elements[FAV].otherTextFrom = "brands";
      });
      for (const survey of [wrong, noOther]) {
        expect(validateV3SurveyReferences(refInput(survey)).invalidParams).toEqual([
          expect.objectContaining({ name: "blocks.1.elements.1.otherTextFrom", code: "invalid_reference" }),
        ]);
      }
    });

    test("a source below the question is misordered", () => {
      const survey = withPiping((elements) => (elements[BRANDS].otherTextFrom = "fav"));

      expect(getV3SurveyPrecedenceInvalidParams(refInput(survey))).toEqual([
        expect.objectContaining({
          name: "blocks.0.elements.1.otherTextFrom",
          code: "misordered_reference",
          identifier: "fav",
        }),
      ]);
    });
  });
});

describe("Set value expressions (ENG-6935)", () => {
  const COMPUTED_DATE_KEY = "clsignup1234567890123456789";

  /** `validSurvey` with its calculate action replaced by `<variableId> = <expression>`. */
  const withSetValue = (expression: unknown, variableId = "clvar123456789012345678901") =>
    ({
      ...validSurvey,
      embeddedFields: [
        { storageKey: "clvar123456789012345678901", source: "computed", dataType: "number" },
        { storageKey: COMPUTED_DATE_KEY, source: "computed", dataType: "date" },
        { storageKey: "account_id", source: "ingested", dataType: "string" },
      ],
      blocks: [
        {
          ...validSurvey.blocks[0],
          logic: [
            {
              ...validSurvey.blocks[0].logic![0],
              actions: [
                {
                  id: "clact123456789012345678901",
                  objective: "calculate",
                  variableId,
                  operator: "assign",
                  value: { type: "expression", value: expression },
                },
              ],
            },
          ],
        },
      ],
    }) as unknown as typeof validSurvey;

  const valuePath = "blocks.0.logic.0.actions.0.value.value";
  const call = (fn: string, ...args: unknown[]) => ({ type: "call", fn, args });

  test("accepts a tree whose references exist, including a computed date only the typed fields declare", () => {
    expect(validateV3SurveyReferences(withSetValue(call("now"), COMPUTED_DATE_KEY))).toEqual({
      ok: true,
      invalidParams: [],
    });
    expect(
      validateV3SurveyReferences(
        withSetValue(call("daysBetween", { type: "variable", value: COMPUTED_DATE_KEY }, call("now")))
      ).ok
    ).toBe(true);
  });

  test("names a dangling reference inside the tree by its exact path", () => {
    const result = validateV3SurveyReferences(
      withSetValue(call("add", { type: "static", value: 1 }, { type: "element", value: "gone" }))
    );

    expect(result.invalidParams).toEqual([
      expect.objectContaining({
        name: `${valuePath}.args.1.value`,
        code: "dangling_reference",
        referenceType: "element",
        missingId: "gone",
      }),
    ]);
  });

  test("names text in arithmetic and a result the field can't hold by their exact paths", () => {
    // `satisfaction` is a text open question.
    expect(
      validateV3SurveyReferences(
        withSetValue(call("add", { type: "static", value: 1 }, { type: "element", value: "satisfaction" }))
      ).invalidParams
    ).toEqual([{ name: `${valuePath}.args.1`, reason: "Expression: + needs numbers, got text" }]);

    expect(validateV3SurveyReferences(withSetValue(call("now"))).invalidParams).toEqual([
      { name: valuePath, reason: "Expression: the result is date, but the field holds number" },
    ]);
  });
});
