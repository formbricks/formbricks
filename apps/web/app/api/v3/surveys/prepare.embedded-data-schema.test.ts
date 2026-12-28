import { TEST_VISIBILITY, createBody, rawCreateBody, survey } from "./__mocks__/prepare-setup";
import { describe, expect, test } from "vitest";
import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { prepareV3SurveyCreate, prepareV3SurveyCreateInput, prepareV3SurveyPatchInput } from "./prepare";
import { ZV3CreateSurveyBody } from "./schemas";
import { serializeV3SurveyResource } from "./serializers";

describe("prepareV3SurveyPatchInput date order lock (ENG-3944)", () => {
  const dateBlock = (format: string) => ({
    id: "clbk1234567890123456789012",
    name: "Main Block",
    elements: [
      {
        id: "birthday",
        type: "date",
        headline: { "en-US": "Birthday", "de-DE": "Geburtstag" },
        required: true,
        code: "birthday",
        format,
      },
    ],
  });

  const stored: TSurvey = {
    ...survey,
    status: "draft",
    blocks: ZV3CreateSurveyBody.parse({ ...rawCreateBody, blocks: [dateBlock("M-d-y")] }).blocks,
  };

  test("refuses a new order once the survey has responses, even as a draft", () => {
    const preparation = prepareV3SurveyPatchInput(
      stored,
      { blocks: [dateBlock("d-M-y")] },
      { hasResponses: true }
    );

    expect(preparation.ok ? null : preparation.validation.invalidParams).toEqual([
      expect.objectContaining({
        code: "immutable_date_format",
        name: "blocks.0.elements.0.format",
        identifier: "birthday",
      }),
    ]);
  });

  test("lets a survey without responses change the order", () => {
    expect(prepareV3SurveyPatchInput(stored, { blocks: [dateBlock("d-M-y")] }).ok).toBe(true);
  });
});

/**
 * Rules before the first question (ENG-6932, json-shapes.md section 4) on the v3 document: create,
 * patch, validate and GET round-trip `startLogic`, and its refusals carry the exact path.
 */
describe("startLogic on the v3 survey document", () => {
  const endingId = "clend123456789012345678901";
  const hiddenFields = { enabled: true, fieldIds: ["panel_id"] };
  const variables = [{ id: "clvar123456789012345678901", name: "segment", type: "text" as const, value: "" }];
  const surveyWithFields = {
    ...survey,
    endings: [
      {
        id: endingId,
        type: "endScreen",
        headline: { default: "Sorry, not for you", "de-DE": "Leider nicht für Sie" },
      },
    ],
    hiddenFields,
    variables,
    // GET also returns the typed fields (ENG-6930); they describe the same fields as the legacy pair.
    embeddedFields: embeddedFieldsFromLegacyInput({ hiddenFields, variables }),
  } as unknown as TSurvey;

  const screenOut = {
    id: "clrule12345678901234567890",
    conditions: {
      id: "clgrp123456789012345678901",
      connector: "and",
      conditions: [
        {
          id: "clcond12345678901234567890",
          leftOperand: { type: "hiddenField", value: "panel_id" },
          operator: "isNotSet",
        },
      ],
    },
    actions: [{ id: "clact123456789012345678901", objective: "jumpToBlock", target: endingId }],
  };

  const getInvalidParams = (preparation: ReturnType<typeof prepareV3SurveyPatchInput>) =>
    preparation.ok ? [] : preparation.validation.invalidParams;

  test("create accepts start logic, and defaults it to none", () => {
    const withRules = prepareV3SurveyCreateInput({
      ...rawCreateBody,
      endings: [{ id: endingId, type: "endScreen", headline: { "en-US": "Sorry", "de-DE": "Schade" } }],
      hiddenFields: { enabled: true, fieldIds: ["panel_id"] },
      startLogic: [screenOut],
    });
    const withoutRules = prepareV3SurveyCreate(createBody);

    expect(withRules.ok ? withRules.document.startLogic : withRules.validation.invalidParams).toEqual([
      screenOut,
    ]);
    expect(withoutRules.ok && withoutRules.document.startLogic).toEqual([]);
  });

  test("patch replaces it, keeps it when omitted, and clears it with null or []", () => {
    const stored = { ...surveyWithFields, startLogic: [screenOut] } as unknown as TSurvey;

    const kept = prepareV3SurveyPatchInput(stored, { name: "Renamed" });
    const cleared = prepareV3SurveyPatchInput(stored, { startLogic: null });
    const emptied = prepareV3SurveyPatchInput(stored, { startLogic: [] });
    const replaced = prepareV3SurveyPatchInput(surveyWithFields, { startLogic: [screenOut] });

    expect(kept.ok && kept.document.startLogic).toEqual([screenOut]);
    expect(cleared.ok && cleared.document.startLogic).toEqual([]);
    expect(emptied.ok && emptied.document.startLogic).toEqual([]);
    expect(replaced.ok && replaced.document.startLogic).toEqual([screenOut]);
  });

  test("GET returns it, [] when the survey has none, and accepts its own output back", () => {
    const stored = { ...surveyWithFields, startLogic: [screenOut] } as unknown as TSurvey;
    const resource = serializeV3SurveyResource(stored, TEST_VISIBILITY);

    expect(resource.startLogic).toEqual([screenOut]);
    expect(serializeV3SurveyResource({ ...survey, startLogic: null }, TEST_VISIBILITY).startLogic).toEqual(
      []
    );

    const roundTrip = prepareV3SurveyPatchInput(stored, JSON.parse(JSON.stringify(resource)), {
      reportedVisibility: resource,
    });
    expect(getInvalidParams(roundTrip)).toEqual([]);
  });

  test("refuses an action other than a jump or a Set value, with the exact path", () => {
    const preparation = prepareV3SurveyPatchInput(surveyWithFields, {
      startLogic: [
        {
          ...screenOut,
          actions: [
            screenOut.actions[0],
            { id: "clact223456789012345678901", objective: "requireAnswer", target: "satisfaction" },
          ],
        },
      ],
    });

    expect(getInvalidParams(preparation)).toEqual([
      expect.objectContaining({ name: "startLogic.0.actions.1" }),
    ]);
  });

  test("refuses an answer in a condition and names the rule's conditions", () => {
    const preparation = prepareV3SurveyPatchInput(surveyWithFields, {
      startLogic: [
        {
          ...screenOut,
          conditions: {
            ...screenOut.conditions,
            conditions: [
              {
                id: "clcond22345678901234567890",
                leftOperand: { type: "element", value: "satisfaction" },
                operator: "isSubmitted",
              },
            ],
          },
        },
      ],
    });

    expect(getInvalidParams(preparation)).toEqual([
      expect.objectContaining({ name: "startLogic.0.conditions" }),
    ]);
  });

  test("refuses a jump to a block or ending that does not exist as a dangling reference", () => {
    const preparation = prepareV3SurveyPatchInput(surveyWithFields, {
      startLogic: [
        { ...screenOut, actions: [{ ...screenOut.actions[0], target: "clmissing2345678901234567" }] },
      ],
    });

    expect(getInvalidParams(preparation)).toEqual([
      expect.objectContaining({
        name: "startLogic.0.actions.0.target",
        code: "dangling_reference",
        identifier: "clmissing2345678901234567",
      }),
    ]);
  });

  test("blames the request when it removes a block start logic still jumps to", () => {
    const secondBlock = {
      id: "clbk2234567890123456789012",
      name: "Second",
      elements: [{ id: "second_q", type: "openText", headline: { default: "More?" }, required: false }],
    };
    const stored = {
      ...surveyWithFields,
      blocks: [...survey.blocks, secondBlock],
      startLogic: [{ ...screenOut, actions: [{ ...screenOut.actions[0], target: secondBlock.id }] }],
    } as unknown as TSurvey;

    const preparation = prepareV3SurveyPatchInput(stored, {
      blocks: JSON.parse(JSON.stringify(serializeV3SurveyResource(survey, TEST_VISIBILITY).blocks)),
    });

    expect(getInvalidParams(preparation)).toEqual([
      expect.objectContaining({ name: "startLogic.0.actions.0.target", code: "dangling_reference" }),
    ]);
  });

  test("rejects unknown keys inside a rule", () => {
    const preparation = prepareV3SurveyPatchInput(surveyWithFields, {
      startLogic: [{ ...screenOut, fallback: endingId }],
    });

    expect(getInvalidParams(preparation)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "startLogic.0.fallback", code: "unsupported_field" }),
      ])
    );
  });
});
describe("typed Embedded Data on the v3 document (ENG-6930)", () => {
  const scoreId = "clvar1234567890123456789012";
  const scoreField = {
    storageKey: scoreId,
    key: null,
    name: "score",
    source: "computed",
    dataType: "number",
    defaultValue: 0,
    locked: false,
  } as const;
  const planField = {
    storageKey: "plan",
    key: null,
    name: "plan",
    source: "ingested",
    dataType: "string",
    defaultValue: null,
    locked: true,
  } as const;

  test("a patch carrying only embeddedFields keeps them, and derives the legacy format from them", () => {
    const preparation = prepareV3SurveyPatchInput(survey, { embeddedFields: [scoreField, planField] });

    expect(preparation.ok).toBe(true);
    if (!preparation.ok) return;
    expect(preparation.document.embeddedFields).toEqual([scoreField, planField]);
    expect(preparation.document.variables).toEqual([
      { id: scoreId, name: "score", type: "number", value: 0 },
    ]);
    expect(preparation.document.hiddenFields).toEqual({ enabled: true, fieldIds: ["plan"] });
  });

  test("a patch carrying only the legacy format carries no embeddedFields, so the stored typing survives", () => {
    const preparation = prepareV3SurveyPatchInput(survey, {
      hiddenFields: { enabled: true, fieldIds: ["plan"] },
    });

    expect(preparation.ok).toBe(true);
    if (!preparation.ok) return;
    expect(preparation.document.embeddedFields).toBeUndefined();
    expect(preparation.document.hiddenFields).toEqual({ enabled: true, fieldIds: ["plan"] });
  });

  test("accepts both formats when they describe the same fields", () => {
    const preparation = prepareV3SurveyPatchInput(survey, {
      embeddedFields: [scoreField, planField],
      variables: [{ id: scoreId, name: "score", type: "number", value: 0 }],
      hiddenFields: { enabled: true, fieldIds: ["plan"] },
    });

    expect(preparation.ok).toBe(true);
  });

  test("refuses both formats when they disagree, naming the paths, as an Embedded Data error", () => {
    const preparation = prepareV3SurveyPatchInput(survey, {
      embeddedFields: [scoreField, planField],
      variables: [{ id: scoreId, name: "total", type: "number", value: 0 }],
      hiddenFields: { enabled: true, fieldIds: ["plan", "region"] },
    });

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.origin).toBe("embeddedFields");
    expect(preparation.validation.invalidParams.map((param) => param.name)).toEqual([
      "variables.0.name",
      "hiddenFields.fieldIds.1",
    ]);
  });

  test("refuses a computed field the legacy variables leave out, at its embeddedFields entry", () => {
    const preparation = prepareV3SurveyPatchInput(survey, { embeddedFields: [scoreField], variables: [] });

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.validation.invalidParams.map((param) => param.name)).toEqual(["embeddedFields.0"]);
  });

  test("refuses a computed number field whose storage key is not a legacy variable id", () => {
    // A computed number or string field's storageKey is also its legacy variable id, which must be
    // lowercase a–z and 0–9: the schema admits `sales_score`, preparation refuses it (ENG-7264 docs).
    const preparation = prepareV3SurveyCreate(
      ZV3CreateSurveyBody.parse({
        ...rawCreateBody,
        embeddedFields: [
          { name: "sales", source: "computed", dataType: "number", storageKey: "sales_score" },
        ],
      })
    );

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.validation.invalidParams.map((param) => param.name)).toEqual(["embeddedFields.0"]);
  });

  test("create derives the legacy format from embeddedFields, filling defaults and storage keys", () => {
    const preparation = prepareV3SurveyCreate(
      ZV3CreateSurveyBody.parse({
        ...rawCreateBody,
        embeddedFields: [
          { name: "tier", source: "computed" },
          { name: "utm_source", source: "ingested", locked: true },
        ],
      })
    );

    expect(preparation.ok).toBe(true);
    if (!preparation.ok) return;
    const [tier, utm] = preparation.document.embeddedFields ?? [];
    expect(tier).toMatchObject({ key: null, name: "tier", dataType: "string", defaultValue: null });
    expect(tier.storageKey).toMatch(/^[a-z0-9]{24,}$/);
    expect(utm).toEqual({
      storageKey: "utm_source",
      key: null,
      name: "utm_source",
      source: "ingested",
      dataType: "string",
      defaultValue: null,
      locked: true,
    });
    expect(preparation.document.variables).toEqual([
      { id: tier.storageKey, name: "tier", type: "text", value: "" },
    ]);
    expect(preparation.document.hiddenFields).toEqual({ enabled: true, fieldIds: ["utm_source"] });
  });

  test("create refuses a disagreeing legacy format too", () => {
    const preparation = prepareV3SurveyCreate(
      ZV3CreateSurveyBody.parse({
        ...rawCreateBody,
        embeddedFields: [planField],
        hiddenFields: { enabled: true, fieldIds: ["region"] },
      })
    );

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.origin).toBe("embeddedFields");
    expect(preparation.validation.invalidParams.map((param) => param.name)).toEqual([
      "hiddenFields.fieldIds.0",
      "embeddedFields.0",
    ]);
  });

  test("refuses a field the legacy format could not store, at its entry", () => {
    const preparation = prepareV3SurveyPatchInput(survey, {
      embeddedFields: [{ ...scoreField, storageKey: "not-a-cuid" }],
    });

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.origin).toBe("embeddedFields");
    expect(preparation.validation.invalidParams[0]?.name).toBe("embeddedFields.0");
  });

  test("refuses two fields at one storage key", () => {
    const preparation = prepareV3SurveyPatchInput(survey, {
      embeddedFields: [planField, { ...planField, name: "plan copy" }],
    });

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.validation.invalidParams).toEqual([
      expect.objectContaining({ name: "embeddedFields.1.storageKey", code: "duplicate_identifier" }),
    ]);
  });
});

describe("embeddedFields schema rules (ENG-6930)", () => {
  const parseCreate = (embeddedFields: unknown[]) =>
    ZV3CreateSurveyBody.safeParse({ ...rawCreateBody, embeddedFields });
  const issuePaths = (result: ReturnType<typeof parseCreate>) =>
    result.success ? [] : result.error.issues.map((issue) => issue.path.join("."));

  test("a computed field takes the types the logic engine computes: text, number, (ENG-6935) date and (ENG-6973) true/false", () => {
    expect(parseCreate([{ name: "due", source: "computed", dataType: "date" }]).success).toBe(true);
    expect(
      parseCreate([{ name: "flag", source: "computed", dataType: "boolean", defaultValue: false }]).success
    ).toBe(true);
    expect(
      issuePaths(parseCreate([{ name: "flag", source: "computed", dataType: "boolean", defaultValue: "no" }]))
    ).toEqual(["embeddedFields.0.defaultValue"]);
  });

  test("an ingested field may be a date, with an ISO default", () => {
    expect(
      parseCreate([{ name: "signup", source: "ingested", dataType: "date", defaultValue: "2026-01-31" }])
        .success
    ).toBe(true);
    expect(
      issuePaths(parseCreate([{ name: "signup", source: "ingested", dataType: "date", defaultValue: 3 }]))
    ).toEqual(["embeddedFields.0.defaultValue"]);
  });

  test("only ingested fields can be locked", () => {
    expect(issuePaths(parseCreate([{ name: "tier", source: "computed", locked: true }]))).toEqual([
      "embeddedFields.0.locked",
    ]);
  });

  test("a local field needs its name and source; a library field needs only its key", () => {
    expect(issuePaths(parseCreate([{ dataType: "string" }]))).toEqual([
      "embeddedFields.0.name",
      "embeddedFields.0.source",
    ]);
    expect(parseCreate([{ key: "plan_tier" }]).success).toBe(true);
  });

  test("rejects an unknown key inside an entry", () => {
    expect(issuePaths(parseCreate([{ name: "tier", source: "computed", id: "x" }]))).toContain(
      "embeddedFields.0.id"
    );
  });

  test("caps the name, the library key and a text default at their boundary", () => {
    const at = (length: number) => "a".repeat(length);
    expect(parseCreate([{ name: at(255), source: "ingested", defaultValue: at(1000) }]).success).toBe(true);
    expect(parseCreate([{ key: at(255) }]).success).toBe(true);
    expect(issuePaths(parseCreate([{ name: at(256), source: "ingested" }]))).toEqual([
      "embeddedFields.0.name",
    ]);
    expect(issuePaths(parseCreate([{ key: at(256) }]))).toEqual(["embeddedFields.0.key"]);
    expect(issuePaths(parseCreate([{ name: "plan", source: "ingested", defaultValue: at(1001) }]))).toEqual([
      "embeddedFields.0.defaultValue",
    ]);
  });

  test("refuses a NULL byte in any text Postgres would store, as a 400 at its path", () => {
    expect(issuePaths(parseCreate([{ name: "pl\u0000an", source: "ingested" }]))).toEqual([
      "embeddedFields.0.name",
    ]);
    expect(issuePaths(parseCreate([{ key: "plan\u0000" }]))).toEqual(["embeddedFields.0.key"]);
    expect(issuePaths(parseCreate([{ name: "plan", source: "ingested", defaultValue: "a\u0000b" }]))).toEqual(
      ["embeddedFields.0.defaultValue"]
    );
  });
});
