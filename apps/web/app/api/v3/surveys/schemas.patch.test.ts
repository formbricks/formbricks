import { validCreateBody } from "./__mocks__/schemas-fixtures";
import { assert, describe, expect, test } from "vitest";
import { z } from "zod";
import { validateElementLabels } from "@formbricks/types/surveys/elements-validation";
import { formatZodIssues } from "@/app/api/v3/lib/api-wrapper-input";
import { V3_INVALID_PARAM_REASON_MAX_CHARS } from "@/app/api/v3/lib/invalid-params";
import { LINEAR_COST_GROWTH, costGrowth } from "@/lib/__fixtures__/work";
import {
  ZV3CreateSurveyBody,
  ZV3PatchSurveyBody,
  ZV3SurveyDocumentBase,
  createZV3PatchSurveyBodySchema,
  formatV3ZodInvalidParams,
} from "./schemas";

describe("ZV3PatchSurveyBody", () => {
  test("accepts a strict top-level partial and preserves omitted defaults", () => {
    const parsed = ZV3PatchSurveyBody.parse({
      name: "Updated survey",
    });

    expect(parsed).toEqual({ name: "Updated survey" });
  });

  test("accepts the language settings, with null clearing and omission leaving them unchanged", () => {
    expect(ZV3PatchSurveyBody.parse({ showLanguageSwitch: true, autoSelectLanguage: false })).toEqual({
      showLanguageSwitch: true,
      autoSelectLanguage: false,
    });
    expect(ZV3PatchSurveyBody.parse({ autoSelectLanguage: null })).toEqual({ autoSelectLanguage: null });
    expect(ZV3PatchSurveyBody.safeParse({ autoSelectLanguage: "yes" }).success).toBe(false);
  });

  test("rejects an empty patch body", () => {
    const result = ZV3PatchSurveyBody.safeParse({});

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({
      message: "Request body must include at least one updatable field",
    });
  });

  test("rejects immutable and out-of-scope fields", () => {
    const result = ZV3PatchSurveyBody.safeParse({
      id: "clsv1234567890123456789012",
      workspaceId: "clxx1234567890123456789012",
      type: "link",
      defaultLanguage: "de-DE",
      questions: [],
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(
      expect.arrayContaining(["id", "workspaceId", "type", "defaultLanguage", "questions"])
    );
  });

  test("rejects patch languages that mark a non-current locale as default", () => {
    const result = createZV3PatchSurveyBodySchema("en-US").safeParse({
      languages: [{ code: "de-DE", default: true, enabled: true }],
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({
      message: "The default language entry must match defaultLanguage",
      path: ["languages", 0, "default"],
    });
  });

  test("accepts patch languages that keep the current default locale", () => {
    const parsed = createZV3PatchSurveyBodySchema("en-US").parse({
      languages: [
        { code: "en_us", default: true, enabled: true },
        { code: "de-DE", enabled: false },
      ],
    });

    expect(parsed.languages).toEqual([
      { code: "en-US", default: true, enabled: true },
      { code: "de-DE", enabled: false },
    ]);
  });

  test("normalizes patch translation maps using the current default language", () => {
    const parsed = createZV3PatchSurveyBodySchema("de-DE").parse({
      blocks: [
        {
          id: "clbk1234567890123456789012",
          name: "Main Block",
          elements: [
            {
              id: "satisfaction",
              type: "openText",
              headline: { de_de: "Hallo", en_us: "Hello" },
              required: true,
            },
          ],
        },
      ],
    });

    expect(parsed.blocks?.[0].elements[0]).toMatchObject({
      headline: { default: "Hallo", "en-US": "Hello" },
    });
    expect(parsed).not.toHaveProperty("defaultLanguage");
  });

  test("allows existing legacy language codes only through the patch compatibility context", () => {
    const parsed = createZV3PatchSurveyBodySchema("gu", {
      allowedLanguageCodes: ["gu"],
    }).parse({
      metadata: {
        title: { gu: "Legacy Gujarati survey" },
      },
      languages: [{ code: "gu", default: true, enabled: true }],
    });

    expect(parsed).toMatchObject({
      metadata: { title: { default: "Legacy Gujarati survey" } },
      languages: [{ code: "gu", default: true, enabled: true }],
    });
  });

  test("rejects newly introduced non-canonical patch languages without compatibility context", () => {
    const result = createZV3PatchSurveyBodySchema("en-US", {
      allowedLanguageCodes: ["en-US"],
    }).safeParse({
      languages: [{ code: "gu", enabled: true }],
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({
      message: "Language 'gu' is not a valid locale code",
      path: ["languages", 0, "code"],
    });
  });

  test("rejects distribution and targeting when patching a link survey", () => {
    const result = createZV3PatchSurveyBodySchema("en-US", undefined, "link").safeParse({
      distribution: { displayOption: "displayOnce" },
      targeting: { filters: [] },
    });

    assert.isFalse(result.success);
    expect(formatV3ZodInvalidParams(result.error, "body")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "distribution", code: "unsupported_field" }),
        expect.objectContaining({ name: "targeting", code: "unsupported_field" }),
      ])
    );
  });

  test("accepts distribution and targeting when patching an app survey", () => {
    const parsed = createZV3PatchSurveyBodySchema("en-US", undefined, "app").parse({
      distribution: { displayOption: "displayMultiple" },
      targeting: { filters: [] },
    });

    expect(parsed.distribution).toMatchObject({ displayOption: "displayMultiple" });
    expect(parsed.targeting).toEqual({ filters: [] });
  });

  describe("targeting a saved segment (ENG-7746)", () => {
    const SEGMENT_ID = "clsgshared0000000000000001";
    const patchApp = createZV3PatchSurveyBodySchema("en-US", undefined, "app");
    const invalidParamsOf = (result: ReturnType<typeof patchApp.safeParse>) =>
      result.success ? [] : formatV3ZodInvalidParams(result.error, "body");

    test("names the invalid filter field inside the targeting union", () => {
      const result = patchApp.safeParse({
        targeting: { filters: [{ id: 42, connector: null, resource: [] }] },
      });

      const params = invalidParamsOf(result);
      expect(params.map(({ name }) => name)).toEqual(["targeting.filters.0.id"]);
      expect(params[0].reason).toContain("expected string");
      expect(params[0].reason).not.toContain("42");
    });

    test("the create wrapper and survey validation agree on a nested filter error", () => {
      const targeting = {
        filters: [{ id: SEGMENT_ID, connector: null, resource: [{ id: 42, connector: null, resource: [] }] }],
      };
      const create = ZV3CreateSurveyBody.safeParse({ ...validCreateBody, type: "app", targeting });
      const document = ZV3SurveyDocumentBase.safeParse({
        name: validCreateBody.name,
        blocks: validCreateBody.blocks,
        targeting,
      });
      assert.isFalse(create.success);
      assert.isFalse(document.success);

      const params = formatZodIssues(create.error, "body");
      expect(params.map(({ name }) => name)).toEqual(["targeting.filters.0.resource.0.id"]);
      expect(params).toEqual(formatV3ZodInvalidParams(document.error, "body"));
    });

    test("accepts a segmentId", () => {
      expect(patchApp.parse({ targeting: { segmentId: SEGMENT_ID } }).targeting).toEqual({
        segmentId: SEGMENT_ID,
      });
    });

    test("refuses filters and segmentId together", () => {
      const result = patchApp.safeParse({ targeting: { filters: [], segmentId: SEGMENT_ID } });

      expect(result.success).toBe(false);
      expect(invalidParamsOf(result)).toEqual([
        expect.objectContaining({ name: "targeting", reason: expect.stringContaining("not both") }),
      ]);
    });

    test("refuses a targeting with neither", () => {
      expect(invalidParamsOf(patchApp.safeParse({ targeting: {} }))).toEqual([
        expect.objectContaining({ name: "targeting", code: "missing_required_field" }),
      ]);
    });

    test("refuses an unknown key and a segmentId that is not a cuid2", () => {
      expect(invalidParamsOf(patchApp.safeParse({ targeting: { segmentId: SEGMENT_ID, x: 1 } }))).toEqual([
        expect.objectContaining({ name: "targeting.x", code: "unsupported_field" }),
      ]);
      expect(patchApp.safeParse({ targeting: { segmentId: "not a cuid" } }).success).toBe(false);
      expect(patchApp.safeParse({ targeting: { segmentId: "clsg\u0000" } }).success).toBe(false);
    });

    test("is refused on create, which takes the survey's own filters", () => {
      const result = ZV3CreateSurveyBody.safeParse({
        ...validCreateBody,
        type: "app",
        targeting: { segmentId: SEGMENT_ID },
      });

      assert.isFalse(result.success);
      expect(formatV3ZodInvalidParams(result.error, "body")).toEqual([
        expect.objectContaining({ name: "targeting.segmentId", code: "unsupported_field" }),
      ]);
    });
  });
});

describe("formatV3ZodInvalidParams", () => {
  // Built from the real validator rather than a literal message: the marker only reaches clients
  // because these shared validators embed it, so a hand-written fixture would assert nothing.
  const buildBlankTranslationIssue = (): z.core.$ZodIssue => {
    const language = {
      id: "clln1234567890123456789012",
      code: "de-DE",
      alias: null,
      workspaceId: "clxx1234567890123456789012",
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const issue = validateElementLabels(
      "headline",
      { default: "What should we improve?", "de-DE": "   " },
      [
        {
          language: { ...language, id: "clle1234567890123456789012", code: "en-US" },
          default: true,
          enabled: true,
        },
        { language, default: false, enabled: true },
      ],
      0,
      0
    );

    if (!issue) {
      throw new Error("expected the label validator to reject a blank translation");
    }

    return issue as z.core.$ZodIssue;
  };

  test("strips the editor-only -fLang- delimiter from the reason", () => {
    const issue = buildBlankTranslationIssue();
    expect(issue.message).toContain("-fLang-");

    const [invalidParam] = formatV3ZodInvalidParams(new z.ZodError([issue]), "body");

    expect(invalidParam.reason).not.toContain("-fLang-");
    expect(invalidParam.reason).toBe(
      "The question in question 1 of block 1 is missing for the following languages: de-DE"
    );
    expect(invalidParam.name).toBe("blocks.0.elements.0.headline");
  });

  test("leaves a reason without the delimiter untouched", () => {
    const result = ZV3CreateSurveyBody.safeParse({ ...validCreateBody, defaultLanguage: "not a locale" });

    assert.isFalse(result.success);
    expect(formatV3ZodInvalidParams(result.error, "body")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: "Language 'not a locale' is not a valid locale code" }),
      ])
    );
  });

  test("normalizes the comma-joined ending-card shape too", () => {
    const issue = {
      code: "custom",
      message:
        "The button label on the Ending card 2 is missing for the following languages:  -fLang- de, fr",
      path: ["endings", 1, "buttonLabel"],
    } as z.core.$ZodIssue;

    const [invalidParam] = formatV3ZodInvalidParams(new z.ZodError([issue]), "body");

    expect(invalidParam.reason).toBe(
      "The button label on the Ending card 2 is missing for the following languages: de, fr"
    );
  });

  // A caller-supplied language code reaches `reason` verbatim (createZV3SurveyLanguageTag interpolates
  // it and only trims the ends), so a long interior whitespace run is reachable from one request. The
  // previous `/\s*-fLang-\s*/` implementation was quadratic on exactly that input — ~5s server-side at
  // 100k characters.
  test.each([
    ["no marker present", false],
    ["marker present", true],
  ])("stays linear on a %s whitespace run", (_label, withMarker) => {
    const errorWithRun = (runLength: number) => {
      const code = `a${" ".repeat(runLength)}b`;
      const message = withMarker
        ? `Language '${code}' is not valid: -fLang- de-DE`
        : `Language '${code}' is not a valid locale code`;
      return new z.ZodError([{ code: "custom", message, path: ["languages", 0, "code"] }]);
    };
    const format = (error: z.ZodError) => formatV3ZodInvalidParams(error, "body");

    const error = errorWithRun(32_000);
    const [invalidParam] = format(error);

    // Whole expected string, not fragments: the caller's interior run survives untouched, only the
    // marker and the whitespace adjoining it are collapsed, and a marker-free message is identical,
    // up to the reply's echo limit (ENG-4100).
    const expected = error.issues[0].message.replace(" -fLang-", "");
    expect(invalidParam.reason).toBe(`${expected.slice(0, V3_INVALID_PARAM_REASON_MAX_CHARS)}…`);
    expect(costGrowth(errorWithRun, format, 32_000)).toBeLessThan(LINEAR_COST_GROWTH);
  });
});
