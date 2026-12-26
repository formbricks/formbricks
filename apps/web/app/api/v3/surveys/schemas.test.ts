import { validCreateBody } from "./__mocks__/schemas-fixtures";
import { assert, describe, expect, test } from "vitest";
import { ZV3CreateSurveyBody, ZV3CreateSurveyImportDraftBody, formatV3ZodInvalidParams } from "./schemas";

describe("ZV3CreateSurveyImportDraftBody", () => {
  test("parses a draft like the create body", () => {
    expect(ZV3CreateSurveyImportDraftBody.parse(validCreateBody)).toEqual(
      ZV3CreateSurveyBody.parse(validCreateBody)
    );
  });

  // ENG-7508: the client sends the reviewed draft back, so it must not choose the survey's visibility.
  test.each(["workspace", "restricted"])("refuses a draft naming visibility %s", (visibility) => {
    expect(ZV3CreateSurveyBody.safeParse({ ...validCreateBody, visibility }).success).toBe(true);

    const result = ZV3CreateSurveyImportDraftBody.safeParse({ ...validCreateBody, visibility });

    expect(result.success).toBe(false);
    expect(formatV3ZodInvalidParams(result.error!, "data")).toContainEqual(
      expect.objectContaining({ name: "visibility", code: "unsupported_field" })
    );
  });
});

describe("ZV3CreateSurveyBody", () => {
  // Regression (ENG-2411): `buttonUrl` used to be validated with `z.url()`, which accepts any value
  // `new URL()` parses — `javascript:` included — so a script-capable scheme reached the renderer, where
  // it is handed to `window.open()`.
  const ctaCreateBody = (buttonUrl: string) => ({
    ...validCreateBody,
    blocks: [
      {
        ...validCreateBody.blocks[0],
        elements: [
          {
            id: "cta",
            type: "cta",
            headline: { "en-US": "Read the docs" },
            required: false,
            buttonExternal: true,
            ctaButtonLabel: { "en-US": "Open" },
            buttonUrl,
          },
        ],
      },
    ],
  });
  test("accepts a valid block-based create body and applies public defaults", () => {
    const parsed = ZV3CreateSurveyBody.parse(validCreateBody);

    expect(parsed).toMatchObject({
      workspaceId: validCreateBody.workspaceId,
      name: "Product Feedback",
      type: "link",
      status: "draft",
      metadata: {},
      defaultLanguage: "en-US",
      languages: [],
      showLanguageSwitch: null,
      autoSelectLanguage: null,
      welcomeCard: { enabled: false },
      endings: [],
      hiddenFields: { enabled: false },
      variables: [],
    });
    expect(parsed.blocks[0].elements[0]).toMatchObject({
      headline: { default: "What should we improve?" },
    });
  });

  test("generates server-managed block and variable ids on create when omitted", () => {
    const parsed = ZV3CreateSurveyBody.parse({
      ...validCreateBody,
      blocks: [
        {
          name: "Generated ID Block",
          elements: validCreateBody.blocks[0].elements,
        },
      ],
      variables: [
        {
          name: "score",
          type: "number",
          value: 0,
        },
      ],
    });

    expect(parsed.blocks[0].id).toEqual(expect.any(String));
    expect(parsed.blocks[0].id.length).toBeGreaterThan(0);
    expect(parsed.variables[0].id).toEqual(expect.any(String));
    expect(parsed.variables[0].id.length).toBeGreaterThan(0);
  });

  test("normalizes locale maps and language codes before shared survey validation", () => {
    const parsed = ZV3CreateSurveyBody.parse({
      ...validCreateBody,
      defaultLanguage: "en_us",
      languages: [{ code: "de_de" }],
      welcomeCard: {
        enabled: true,
        headline: { en_us: "Welcome", de_de: "Willkommen" },
      },
      blocks: [
        {
          ...validCreateBody.blocks[0],
          elements: [
            {
              ...validCreateBody.blocks[0].elements[0],
              headline: { en_us: "Hello", de_de: "Hallo" },
            },
          ],
        },
      ],
    });

    expect(parsed.defaultLanguage).toBe("en-US");
    expect(parsed.languages).toEqual([{ code: "de-DE", enabled: true }]);
    expect(parsed.welcomeCard).toMatchObject({
      headline: { default: "Welcome", "de-DE": "Willkommen" },
    });
    expect(parsed.blocks[0].elements[0]).toMatchObject({
      headline: { default: "Hello", "de-DE": "Hallo" },
    });
  });

  test("rejects an invalid defaultLanguage instead of silently defaulting", () => {
    const result = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      defaultLanguage: "not a locale",
    });

    assert.isFalse(result.success);
    expect(formatV3ZodInvalidParams(result.error, "body")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "defaultLanguage",
          reason: "Language 'not a locale' is not a valid locale code",
          code: "invalid_locale",
        }),
      ])
    );
  });

  test("rejects duplicate locale keys after normalization", () => {
    const result = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      blocks: [
        {
          ...validCreateBody.blocks[0],
          elements: [
            {
              ...validCreateBody.blocks[0].elements[0],
              headline: { "en-US": "Hello", en_us: "Duplicate" },
            },
          ],
        },
      ],
    });

    assert.isFalse(result.success);
    expect(formatV3ZodInvalidParams(result.error, "body")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "blocks.0.elements.0.headline.en_us",
          reason: "Language key 'en_us' duplicates 'en-US' after locale normalization",
          code: "duplicate_locale",
        }),
      ])
    );
  });

  test("accepts the language settings on create", () => {
    const parsed = ZV3CreateSurveyBody.parse({
      ...validCreateBody,
      showLanguageSwitch: true,
      autoSelectLanguage: true,
    });

    expect(parsed).toMatchObject({ showLanguageSwitch: true, autoSelectLanguage: true });
    expect(ZV3CreateSurveyBody.safeParse({ ...validCreateBody, autoSelectLanguage: 1 }).success).toBe(false);
  });

  test("rejects unsupported top-level fields instead of silently ignoring them", () => {
    const result = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      questions: [],
      styling: {},
      createdBy: "user_1",
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(
      expect.arrayContaining(["questions", "styling", "createdBy"])
    );
  });

  test("rejects unsupported nested fields instead of stripping them", () => {
    const result = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      blocks: [
        {
          ...validCreateBody.blocks[0],
          targeting: {},
          elements: [
            {
              ...validCreateBody.blocks[0].elements[0],
              analytics: {},
            },
          ],
        },
      ],
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(
      expect.arrayContaining(["blocks.0.targeting", "blocks.0.elements.0.analytics"])
    );
  });

  test("accepts a signature element and defaults allowTypedSignature to true", () => {
    const body = (extra: Record<string, unknown> = {}) => ({
      ...validCreateBody,
      blocks: [
        {
          ...validCreateBody.blocks[0],
          elements: [
            { id: "sign", type: "signature", headline: { "en-US": "Sign here" }, required: true, ...extra },
          ],
        },
      ],
    });

    const parsed = ZV3CreateSurveyBody.parse(body());
    expect(parsed.blocks[0].elements[0]).toMatchObject({ type: "signature", allowTypedSignature: true });

    const withoutTyping = ZV3CreateSurveyBody.parse(body({ allowTypedSignature: false }));
    expect(withoutTyping.blocks[0].elements[0]).toMatchObject({ allowTypedSignature: false });
  });

  test("rejects allowTypedSignature on an element that is not a signature, and file fields on a signature", () => {
    const withElement = (element: Record<string, unknown>) => ({
      ...validCreateBody,
      blocks: [{ ...validCreateBody.blocks[0], elements: [element] }],
    });

    const onText = ZV3CreateSurveyBody.safeParse(
      withElement({ ...validCreateBody.blocks[0].elements[0], allowTypedSignature: true })
    );
    expect(onText.success).toBe(false);
    expect(onText.error?.issues.map((issue) => issue.path.join("."))).toContain(
      "blocks.0.elements.0.allowTypedSignature"
    );

    const fileFieldsOnSignature = ZV3CreateSurveyBody.safeParse(
      withElement({
        id: "sign",
        type: "signature",
        headline: { "en-US": "Sign here" },
        required: true,
        allowedFileExtensions: ["pdf"],
        maxSizeInMB: 5,
      })
    );
    expect(fileFieldsOnSignature.success).toBe(false);
    expect(fileFieldsOnSignature.error?.issues.map((issue) => issue.path.join("."))).toEqual(
      expect.arrayContaining(["blocks.0.elements.0.allowedFileExtensions", "blocks.0.elements.0.maxSizeInMB"])
    );
  });

  // ADR 0120: copies and Formbricks files carry optimizePhotos; a missing value stays missing (off).
  test("keeps optimizePhotos on a file upload element and leaves it unset when missing", () => {
    const withElement = (element: Record<string, unknown>) => ({
      ...validCreateBody,
      blocks: [{ ...validCreateBody.blocks[0], elements: [element] }],
    });
    const fileUpload = {
      id: "receipt",
      type: "fileUpload",
      headline: { "en-US": "Upload your receipt" },
      required: false,
      allowMultipleFiles: false,
      maxSizeInMB: 5,
    };

    const on = ZV3CreateSurveyBody.parse(withElement({ ...fileUpload, optimizePhotos: true }));
    expect(on.blocks[0].elements[0]).toMatchObject({ type: "fileUpload", optimizePhotos: true });

    const missing = ZV3CreateSurveyBody.parse(withElement(fileUpload));
    expect(missing.blocks[0].elements[0]).not.toHaveProperty("optimizePhotos");

    const onText = ZV3CreateSurveyBody.safeParse(
      withElement({ ...validCreateBody.blocks[0].elements[0], optimizePhotos: true })
    );
    expect(onText.success).toBe(false);
    expect(onText.error?.issues.map((issue) => issue.path.join("."))).toContain(
      "blocks.0.elements.0.optimizePhotos"
    );
  });

  test("rejects element fields that do not belong to the selected element type", () => {
    const result = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      blocks: [
        {
          ...validCreateBody.blocks[0],
          elements: [
            {
              ...validCreateBody.blocks[0].elements[0],
              buttonUrl: "https://example.com",
              scale: "star",
            },
          ],
        },
      ],
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toContain(
      "blocks.0.elements.0.buttonUrl"
    );
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toContain("blocks.0.elements.0.scale");
    expect(
      result.error?.issues.find((issue) => issue.path.join(".") === "blocks.0.elements.0.buttonUrl")
    ).toMatchObject({
      message: expect.stringContaining("element type 'openText'"),
    });
  });

  test.each([
    "javascript:alert(document.domain)",
    "JavaScript:alert(1)",
    "java\tscript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
  ])("rejects a cta buttonUrl with the script-capable scheme %j", (buttonUrl) => {
    const result = ZV3CreateSurveyBody.safeParse(ctaCreateBody(buttonUrl));

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toContain(
      "blocks.0.elements.0.buttonUrl"
    );
  });

  test.each([
    "https://formbricks.com/docs",
    "http://example.com/docs",
    "http://localhost:3000/docs",
    "mailto:support@example.com",
    "tel:+123456789",
  ])("accepts a cta buttonUrl with the safe scheme %j", (buttonUrl) => {
    expect(ZV3CreateSurveyBody.safeParse(ctaCreateBody(buttonUrl)).success).toBe(true);
  });

  test("rejects choice fields that do not belong to the selected element type", () => {
    const result = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      blocks: [
        {
          ...validCreateBody.blocks[0],
          elements: [
            {
              id: "choices",
              type: "multipleChoiceSingle",
              headline: { "en-US": "Pick one" },
              required: true,
              choices: [
                { id: "choice_1", label: { "en-US": "A" }, imageUrl: "https://example.com/a.png" },
                { id: "choice_2", label: { "en-US": "B" } },
              ],
            },
          ],
        },
      ],
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toContain(
      "blocks.0.elements.0.choices.0.imageUrl"
    );
    expect(
      result.error?.issues.find((issue) => issue.path.join(".") === "blocks.0.elements.0.choices.0.imageUrl")
    ).toMatchObject({
      message: expect.stringContaining("Allowed fields: code, earlierLabels, hidden, id, label, showIf"),
    });
  });

  test("does not rewrite locale-shaped objects in logic metadata", () => {
    const result = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      blocks: [
        {
          ...validCreateBody.blocks[0],
          elements: [
            {
              ...validCreateBody.blocks[0].elements[0],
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
                    leftOperand: {
                      type: "element",
                      value: "satisfaction",
                      meta: { "en-US": "metadata" },
                    },
                    operator: "isSubmitted",
                  },
                ],
              },
              actions: [
                {
                  id: "clact123456789012345678901",
                  objective: "requireAnswer",
                  target: "satisfaction",
                },
              ],
            },
          ],
        },
      ],
    });

    expect(result.success).toBe(true);
    if (!result.success) {
      throw new Error("Expected schema validation to pass");
    }
    expect(result.data.blocks[0].logic?.[0].conditions.conditions[0]).toMatchObject({
      leftOperand: {
        meta: { "en-US": "metadata" },
      },
    });
  });

  test("accepts show-if on blocks and elements, and rejects unknown keys inside it (ENG-6931)", () => {
    const showIf = {
      id: "clshowifgroup00000000001",
      connector: "and",
      conditions: [
        {
          id: "clshowifcond000000000001",
          leftOperand: { type: "hiddenField", value: "plan" },
          operator: "isSet",
        },
      ],
    };
    const withShowIf = (condition: Record<string, unknown>) => ({
      ...validCreateBody,
      hiddenFields: { enabled: true, fieldIds: ["plan"] },
      blocks: [
        {
          ...validCreateBody.blocks[0],
          showIf: { ...showIf, conditions: [condition] },
          elements: [{ ...validCreateBody.blocks[0].elements[0], showIf }],
        },
      ],
    });

    const accepted = ZV3CreateSurveyBody.safeParse(withShowIf(showIf.conditions[0]));
    expect(accepted.error?.issues ?? []).toEqual([]);
    expect(accepted.data?.blocks[0].showIf).toEqual(showIf);
    expect(accepted.data?.blocks[0].elements[0].showIf).toEqual(showIf);

    const rejected = ZV3CreateSurveyBody.safeParse(withShowIf({ ...showIf.conditions[0], note: "x" }));
    expect(rejected.error?.issues.map((issue) => issue.path.join("."))).toContain(
      "blocks.0.showIf.conditions.0.note"
    );
  });

  test("accepts show-if and hidden on choices, picture choices and matrix rows and columns (ENG-6937)", () => {
    const showIf = {
      id: "clshowifgroup00000000001",
      connector: "and",
      conditions: [
        {
          id: "clshowifcond000000000001",
          leftOperand: { type: "hiddenField", value: "plan" },
          operator: "isSet",
        },
      ],
    };
    const option = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      label: { "en-US": id },
      ...extra,
    });
    const body = (extra: Record<string, unknown> = {}) => ({
      ...validCreateBody,
      hiddenFields: { enabled: true, fieldIds: ["plan"] },
      blocks: [
        {
          ...validCreateBody.blocks[0],
          elements: [
            {
              id: "pick",
              type: "multipleChoiceMulti",
              headline: { "en-US": "Pick" },
              required: false,
              choices: [option("a", { showIf, ...extra }), option("b", { hidden: true })],
            },
            {
              id: "poster",
              type: "pictureSelection",
              headline: { "en-US": "Poster" },
              required: false,
              choices: [
                { id: "pa", imageUrl: "https://example.com/a.png", hidden: true },
                { id: "pb", imageUrl: "https://example.com/b.png", showIf },
              ],
            },
            {
              id: "grid",
              type: "matrix",
              headline: { "en-US": "Rate" },
              required: false,
              rows: [option("r1", { showIf }), option("r2")],
              columns: [option("c1"), option("c2", { hidden: true })],
            },
          ],
        },
      ],
    });

    const accepted = ZV3CreateSurveyBody.safeParse(body());
    expect(accepted.error?.issues ?? []).toEqual([]);
    const elements = accepted.data?.blocks[0].elements as unknown as Record<
      string,
      Record<string, unknown>[]
    >[];
    expect(elements[0].choices[0].showIf).toEqual(showIf);
    expect(elements[0].choices[1].hidden).toBe(true);
    expect(elements[1].choices[0].hidden).toBe(true);
    expect(elements[2].rows[0].showIf).toEqual(showIf);
    expect(elements[2].columns[1].hidden).toBe(true);

    const rejected = ZV3CreateSurveyBody.safeParse(
      body({ showIf: { ...showIf, conditions: [{ ...showIf.conditions[0], note: "x" }] } })
    );
    expect(rejected.error?.issues.map((issue) => issue.path.join("."))).toContain(
      "blocks.0.elements.0.choices.0.showIf.conditions.0.note"
    );
  });
});
