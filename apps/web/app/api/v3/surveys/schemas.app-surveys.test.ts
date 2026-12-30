import { validCreateBody } from "./__mocks__/schemas-fixtures";
import { assert, describe, expect, test } from "vitest";
import { V3_INVALID_PARAMS_MAX } from "@/app/api/v3/lib/invalid-params";
import {
  ZV3CreateSurveyBody,
  ZV3PatchSurveyBody,
  createZV3PatchSurveyBodySchema,
  formatV3ZodInvalidParams,
} from "./schemas";

describe("ZV3CreateSurveyBody", () => {
  test("rejects the internal default translation key in public v3 input", () => {
    const result = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      blocks: [
        {
          ...validCreateBody.blocks[0],
          elements: [
            {
              ...validCreateBody.blocks[0].elements[0],
              headline: { default: "Internal key should not be public" },
            },
          ],
        },
      ],
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0].path.join(".")).toBe("blocks.0.elements.0.headline.default");
  });

  test("preserves arbitrary metadata while normalizing known translatable metadata fields", () => {
    const parsed = ZV3CreateSurveyBody.parse({
      ...validCreateBody,
      metadata: {
        cx_context: {
          "de-DE": "This is arbitrary customer metadata, not translation content",
        },
        title: {
          "en-US": "Feedback Survey",
          "de-DE": "Feedback-Umfrage",
        },
      },
    });

    expect(parsed.metadata).toMatchObject({
      cx_context: {
        "de-DE": "This is arbitrary customer metadata, not translation content",
      },
      title: {
        default: "Feedback Survey",
        "de-DE": "Feedback-Umfrage",
      },
    });
  });

  test("accepts link and app survey types for the public create endpoint", () => {
    expect(ZV3CreateSurveyBody.parse(validCreateBody).type).toBe("link");

    const result = ZV3CreateSurveyBody.parse({
      ...validCreateBody,
      type: "app",
    });

    expect(result.type).toBe("app");
  });

  test("accepts an app survey with distribution + targeting and applies distribution defaults", () => {
    const result = ZV3CreateSurveyBody.parse({
      ...validCreateBody,
      type: "app",
      distribution: {
        displayOption: "respondMultiple",
        recontactDays: 7,
        triggers: [{ actionClassId: "claa1234567890123456789012" }],
      },
      targeting: { filters: [] },
    });

    expect(result.distribution).toMatchObject({
      displayOption: "respondMultiple",
      recontactDays: 7,
      displayPercentage: null,
      displayLimit: null,
      autoClose: null,
      keepEndingCardOpen: false,
      autoComplete: null,
      delay: 0,
      triggers: [{ actionClassId: "claa1234567890123456789012" }],
    });
    expect(result.targeting).toEqual({ filters: [] });
  });

  test("accepts keepEndingCardOpen in distribution and rejects a non-boolean", () => {
    const base = { ...validCreateBody, type: "app" as const };

    expect(
      ZV3CreateSurveyBody.parse({ ...base, distribution: { keepEndingCardOpen: true } }).distribution
    ).toMatchObject({ keepEndingCardOpen: true });
    expect(
      ZV3CreateSurveyBody.safeParse({ ...base, distribution: { keepEndingCardOpen: "yes" } }).success
    ).toBe(false);
  });

  test("takes Finish later in distribution, off when it isn't sent (ENG-8573)", () => {
    const finishLaterOf = (distribution: Record<string, unknown>) =>
      ZV3CreateSurveyBody.parse({ ...validCreateBody, type: "app", distribution }).distribution?.finishLater;

    expect(finishLaterOf({ finishLater: { enabled: true, duration: "24h" } })).toEqual({
      enabled: true,
      duration: "24h",
    });
    expect(finishLaterOf({})).toBeNull();
  });

  test.each([
    ["a time that isn't offered", { enabled: true, duration: "1y" }],
    ["half a setting", { enabled: true }],
    ["an unknown key", { enabled: true, duration: "1w", days: 3 }],
  ])("rejects Finish later with %s (ENG-8573)", (_case, finishLater) => {
    const body = { ...validCreateBody, type: "app", distribution: { finishLater } };

    expect(ZV3CreateSurveyBody.safeParse(body).success).toBe(false);
  });

  test("rejects distribution and targeting on link surveys", () => {
    const result = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      type: "link",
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

  test("accepts displaySome with displayLimit (show at most N times)", () => {
    const result = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      type: "app",
      distribution: { displayOption: "displaySome", displayLimit: 3 },
    });

    assert.isTrue(result.success);
    expect(result.data.distribution).toMatchObject({ displayOption: "displaySome", displayLimit: 3 });
  });

  test("requires displayLimit >= 1 when displayOption is displaySome", () => {
    const noLimit = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      type: "app",
      distribution: { displayOption: "displaySome" },
    });
    assert.isFalse(noLimit.success);
    expect(formatV3ZodInvalidParams(noLimit.error, "body")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "distribution.displayLimit",
          code: "missing_required_field",
        }),
      ])
    );

    const zeroLimit = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      type: "app",
      distribution: { displayOption: "displaySome", displayLimit: 0 },
    });
    expect(zeroLimit.success).toBe(false);
  });

  describe("distribution.displayIntervalDays", () => {
    const parse = (distribution: Record<string, unknown>) =>
      ZV3CreateSurveyBody.safeParse({ ...validCreateBody, type: "app", distribution });

    test.each([1, 30, 365])("accepts %s days with displayOnce", (displayIntervalDays) => {
      const result = parse({ displayOption: "displayOnce", displayIntervalDays });

      assert.isTrue(result.success);
      expect(result.data.distribution).toMatchObject({ displayOption: "displayOnce", displayIntervalDays });
    });

    test("reads days without an option as displayOnce, and no days as show only once", () => {
      const daysOnly = parse({ displayIntervalDays: 30 });
      const neither = parse({});

      expect(daysOnly.success && daysOnly.data.distribution).toMatchObject({
        displayOption: "displayOnce",
        displayIntervalDays: 30,
      });
      expect(neither.success && neither.data.distribution?.displayIntervalDays).toBeNull();
    });

    test.each([0, 366, 1.5, "30"])("refuses %s, naming the field", (displayIntervalDays) => {
      const result = parse({ displayOption: "displayOnce", displayIntervalDays });

      assert.isFalse(result.success);
      expect(formatV3ZodInvalidParams(result.error, "body")).toEqual([
        expect.objectContaining({ name: "distribution.displayIntervalDays" }),
      ]);
    });

    test.each(["displayMultiple", "respondMultiple", "displaySome"])(
      "refuses days with %s, naming the field, and accepts null",
      (displayOption) => {
        const withDays = parse({ displayOption, displayLimit: 3, displayIntervalDays: 30 });

        assert.isFalse(withDays.success);
        expect(formatV3ZodInvalidParams(withDays.error, "body")).toEqual([
          {
            name: "distribution.displayIntervalDays",
            code: "unsupported_field",
            reason: "displayIntervalDays is only supported when displayOption is 'displayOnce'",
          },
        ]);
        expect(parse({ displayOption, displayLimit: 3, displayIntervalDays: null }).success).toBe(true);
      }
    );

    test("applies the same rules to a patch", () => {
      const refused = createZV3PatchSurveyBodySchema("en-US", undefined, "app").safeParse({
        distribution: { displayOption: "respondMultiple", displayIntervalDays: 30 },
      });

      assert.isFalse(refused.success);
      expect(formatV3ZodInvalidParams(refused.error, "body")).toEqual([
        expect.objectContaining({ name: "distribution.displayIntervalDays", code: "unsupported_field" }),
      ]);
    });
  });

  describe("distribution.showConditions", () => {
    const cmsRule = {
      id: "grp1",
      connector: "and",
      conditions: [
        {
          id: "cnd1",
          leftOperand: { type: "page", value: "currentUrl" },
          operator: "containsAnyOf",
          rightOperand: { type: "static", value: ["/plan-compare", "/drug-coverage"] },
        },
        {
          id: "grp2",
          connector: "or",
          conditions: [
            {
              id: "cnd2",
              leftOperand: { type: "visit", value: "timeOnSite" },
              operator: "isGreaterThanOrEqual",
              rightOperand: { type: "static", value: 120 },
            },
            {
              id: "cnd3",
              leftOperand: { type: "visit", value: "pagesViewed" },
              operator: "isGreaterThanOrEqual",
              rightOperand: { type: "static", value: 3 },
            },
          ],
        },
      ],
    };

    test("accepts a rule and defaults to null when omitted", () => {
      const withRule = ZV3CreateSurveyBody.safeParse({
        ...validCreateBody,
        type: "app",
        distribution: { showConditions: cmsRule },
      });
      const without = ZV3CreateSurveyBody.safeParse({ ...validCreateBody, type: "app", distribution: {} });

      expect(withRule.success && withRule.data.distribution?.showConditions).toEqual(cmsRule);
      expect(without.success && without.data.distribution?.showConditions).toBeNull();
    });

    test("stores an empty group as null", () => {
      const result = ZV3CreateSurveyBody.safeParse({
        ...validCreateBody,
        type: "app",
        distribution: { showConditions: { id: "grp1", connector: "and", conditions: [] } },
      });

      expect(result.success && result.data.distribution?.showConditions).toBeNull();
    });

    test("refuses a condition that cannot work, pointing at the field", () => {
      const result = ZV3CreateSurveyBody.safeParse({
        ...validCreateBody,
        type: "app",
        distribution: {
          showConditions: {
            id: "grp1",
            connector: "and",
            conditions: [
              {
                id: "cnd1",
                leftOperand: { type: "visit", value: "pagesViewed" },
                operator: "contains",
                rightOperand: { type: "static", value: "3" },
              },
            ],
          },
        },
      });

      assert.isFalse(result.success);
      expect(formatV3ZodInvalidParams(result.error, "body")).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "distribution.showConditions.conditions.0.operator" }),
        ])
      );
    });
  });

  test("accepts displayPercentage with any displayOption (independent throttle)", () => {
    const result = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      type: "app",
      distribution: { displayOption: "displayOnce", displayPercentage: 50 },
    });

    assert.isTrue(result.success);
    expect(result.data.distribution).toMatchObject({ displayOption: "displayOnce", displayPercentage: 50 });
  });

  test("rejects unsupported fields inside distribution", () => {
    const result = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      type: "app",
      distribution: { displayOption: "displayOnce", surprise: true },
    });

    assert.isFalse(result.success);
    expect(formatV3ZodInvalidParams(result.error, "body")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "distribution.surprise", code: "unsupported_field" }),
      ])
    );
  });

  test("rejects a malformed trigger action class id", () => {
    const result = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      type: "app",
      distribution: { triggers: [{ actionClassId: "not-a-cuid" }] },
    });

    expect(result.success).toBe(false);
  });

  test("rejects malformed locale maps that do not include the default language", () => {
    const result = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      blocks: [
        {
          ...validCreateBody.blocks[0],
          elements: [
            {
              ...validCreateBody.blocks[0].elements[0],
              headline: { "not a locale": "Hello" },
            },
          ],
        },
      ],
    });

    assert.isFalse(result.success);
    expect(formatV3ZodInvalidParams(result.error, "body")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "blocks.0.elements.0.headline.not a locale",
          reason: "Language key 'not a locale' is not a valid locale code",
          code: "invalid_locale",
        }),
      ])
    );
  });

  test("reports missing required element fields before shared element union errors", () => {
    const result = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      blocks: [
        {
          ...validCreateBody.blocks[0],
          elements: [
            {
              id: "feedback",
              type: "openText",
              headline: { "en-US": "Tell us more" },
            },
          ],
        },
      ],
    });

    assert.isFalse(result.success);
    expect(formatV3ZodInvalidParams(result.error, "body")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "blocks.0.elements.0.required",
          reason: "Missing required field 'required' for element type 'openText'",
          code: "missing_required_field",
        }),
      ])
    );
  });

  // ENG-4100: an incomplete element is four problems, and 49k `{}` entries fit in 150 KB. The document
  // pre-pass must stop building them at the response cap, not after the Zod parse has held them all.
  describe("document pre-pass cap", () => {
    const incompleteElements = (count: number) => Array.from({ length: count }, () => ({}));
    const withElements = (elements: unknown[]) => ({
      ...validCreateBody,
      blocks: [{ ...validCreateBody.blocks[0], elements }],
    });

    test("holds at most the response cap of issues however many entries are incomplete", () => {
      const result = ZV3CreateSurveyBody.safeParse(withElements(incompleteElements(1000)));

      assert.isFalse(result.success);
      expect(result.error.issues).toHaveLength(V3_INVALID_PARAMS_MAX);
    });

    test("still counts every problem it did not list", () => {
      const result = ZV3CreateSurveyBody.safeParse(withElements(incompleteElements(1000)));

      assert.isFalse(result.success);
      const params = formatV3ZodInvalidParams(result.error, "body");
      expect(params).toHaveLength(V3_INVALID_PARAMS_MAX);
      expect(params[0]).toMatchObject({
        name: "blocks.0.elements.0.type",
        code: "missing_required_field",
      });
      // 1,000 elements x 3 missing fields (create generates the id, ENG-7264), minus the 49 listed.
      expect(params.at(-1)?.reason).toBe(
        "2951 further problems with this survey document were not reported; fix the ones above and retry"
      );
    });

    test("lists every problem, with no summary, while they fit under the cap", () => {
      const result = ZV3CreateSurveyBody.safeParse(withElements(incompleteElements(12)));

      assert.isFalse(result.success);
      const params = formatV3ZodInvalidParams(result.error, "body");
      expect(params).toHaveLength(36);
      expect(params.every((param) => param.code === "missing_required_field")).toBe(true);
    });

    test("applies to a patch body too", () => {
      const result = ZV3PatchSurveyBody.safeParse({
        blocks: [{ ...validCreateBody.blocks[0], elements: incompleteElements(1000) }],
      });

      assert.isFalse(result.success);
      expect(result.error.issues).toHaveLength(V3_INVALID_PARAMS_MAX);
    });
  });

  test("accepts hideDefaultIcon on an end screen ending", () => {
    const result = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      endings: [
        {
          id: "clend123456789012345678901",
          type: "endScreen",
          headline: { "en-US": "Thanks!" },
          hideDefaultIcon: true,
        },
      ],
    });

    assert.isTrue(result.success);
    expect(result.data.endings?.[0]).toMatchObject({ hideDefaultIcon: true });
  });
});
