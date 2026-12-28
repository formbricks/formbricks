import {
  baseQuestion,
  i18n,
  makeLegacySurvey,
  makeSurvey,
  openTextAnswersResult,
} from "./__mocks__/example-responses.mock";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { type TSurvey } from "@formbricks/types/surveys/types";
import {
  EXAMPLE_AI_GENERATED_TAG_NAME,
  EXAMPLE_IMPRESSION_ONLY_COUNT,
  EXAMPLE_RESPONSE_COUNT,
  buildExampleImpressionTimestamps,
  buildExampleResponsesSchema,
  generateExampleResponseDataset,
  generateExampleResponses,
  toExampleResponseInput,
} from "./example-responses";

const mocks = vi.hoisted(() => ({
  // Typed as async, so an async mock implementation matches what the service returns.
  generateOrganizationAIObject: vi.fn<(input: Record<string, unknown>) => Promise<unknown>>(),
  loggerError: vi.fn(),
}));

const aiTimeoutEnv = vi.hoisted(() => ({ multiplier: 1 }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/env")>();
  return {
    ...original,
    env: {
      ...original.env,
      get AI_TIMEOUT_MULTIPLIER() {
        return aiTimeoutEnv.multiplier;
      },
    },
  };
});

vi.mock("@/lib/ai/service", () => ({
  generateOrganizationAIObject: mocks.generateOrganizationAIObject,
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: mocks.loggerError,
  },
}));

const mockOpenTextAnswers = (survey: TSurvey): void => {
  vi.mocked(mocks.generateOrganizationAIObject).mockResolvedValue(openTextAnswersResult(survey));
};

describe("buildExampleResponsesSchema", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    aiTimeoutEnv.multiplier = 1;
  });

  test("collects supported elements and tracks open-text ids for the text-only LLM schema", () => {
    const survey = makeSurvey([
      { ...baseQuestion, id: "q_text", type: TSurveyElementTypeEnum.OpenText },
      { ...baseQuestion, id: "q_rating", type: TSurveyElementTypeEnum.Rating, scale: "number", range: 5 },
      {
        ...baseQuestion,
        id: "q_choice",
        type: TSurveyElementTypeEnum.MultipleChoiceSingle,
        choices: [
          { id: "c1", label: i18n("Founder") },
          { id: "c2", label: i18n("Engineer") },
        ],
      },
      {
        ...baseQuestion,
        id: "q_file",
        type: TSurveyElementTypeEnum.FileUpload,
        allowMultipleFiles: false,
      },
    ] as unknown as TSurvey["questions"]);

    const { ctx, schema } = buildExampleResponsesSchema(survey);

    expect(ctx.supportedElementIds).toEqual(["q_text", "q_rating", "q_choice"]);
    expect(ctx.openTextElementIds).toEqual(["q_text"]);
    expect(
      schema.safeParse({
        responses: Array.from({ length: EXAMPLE_RESPONSE_COUNT }, (_, index) => ({
          rowId: `row_${index}`,
          answers: [{ elementId: "q_text", answer: `Answer ${index}` }],
        })),
      }).success
    ).toBe(true);
    expect(JSON.stringify(z.toJSONSchema(schema))).not.toContain("propertyNames");
  });

  test("reads legacy survey.questions when blocks are empty", () => {
    const survey = makeLegacySurvey([
      { ...baseQuestion, id: "q_legacy", type: TSurveyElementTypeEnum.OpenText },
    ] as unknown as TSurvey["questions"]);

    const { ctx } = buildExampleResponsesSchema(survey);

    expect(ctx.supportedElementIds).toEqual(["q_legacy"]);
    expect(ctx.openTextElementIds).toEqual(["q_legacy"]);
  });

  test("drops elements that cannot be generated meaningfully", () => {
    const survey = makeSurvey([
      {
        ...baseQuestion,
        id: "q_empty_choice",
        type: TSurveyElementTypeEnum.MultipleChoiceSingle,
        choices: [],
      },
      {
        ...baseQuestion,
        id: "q_empty_matrix",
        type: TSurveyElementTypeEnum.Matrix,
        rows: [{ id: "r1", label: { default: "" } }],
        columns: [{ id: "c1", label: i18n("Good") }],
      },
      {
        ...baseQuestion,
        id: "q_empty_address",
        type: TSurveyElementTypeEnum.Address,
        addressLine1: { show: false, required: false, placeholder: i18n("") },
        addressLine2: { show: false, required: false, placeholder: i18n("") },
        city: { show: false, required: false, placeholder: i18n("") },
        state: { show: false, required: false, placeholder: i18n("") },
        zip: { show: false, required: false, placeholder: i18n("") },
        country: { show: false, required: false, placeholder: i18n("") },
      },
    ] as unknown as TSurvey["questions"]);

    const { ctx } = buildExampleResponsesSchema(survey);

    expect(ctx.supportedElementIds).toEqual([]);
    expect(ctx.openTextElementIds).toEqual([]);
  });
});

describe("generateExampleResponseDataset", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    aiTimeoutEnv.multiplier = 1;
  });

  test("returns an empty dataset when the survey has no supported question types", async () => {
    const survey = makeSurvey([
      {
        ...baseQuestion,
        id: "q_file",
        type: TSurveyElementTypeEnum.FileUpload,
        allowMultipleFiles: false,
      },
    ] as unknown as TSurvey["questions"]);

    const result = await generateExampleResponseDataset({
      survey,
      organizationId: "org_1",
      workspaceId: "workspace_1",
      userId: "user_1",
    });

    expect(result).toEqual({ responses: [], displays: [], tagName: EXAMPLE_AI_GENERATED_TAG_NAME });
    expect(mocks.generateOrganizationAIObject).not.toHaveBeenCalled();
  });

  test("generates closed-ended answers locally with lumpy distributions and no LLM call", async () => {
    const survey = makeSurvey([
      {
        ...baseQuestion,
        id: "q_role",
        type: TSurveyElementTypeEnum.MultipleChoiceSingle,
        choices: [
          { id: "c1", label: i18n("Founder") },
          { id: "c2", label: i18n("Executive") },
          { id: "c3", label: i18n("Product Manager") },
          { id: "c4", label: i18n("Product Owner") },
          { id: "c5", label: i18n("Software Engineer") },
        ],
      },
      { ...baseQuestion, id: "q_rating", type: TSurveyElementTypeEnum.Rating, scale: "number", range: 5 },
    ] as unknown as TSurvey["questions"]);

    const result = await generateExampleResponseDataset({
      survey,
      organizationId: "org_1",
      workspaceId: "workspace_1",
      userId: "user_1",
    });
    const roleCounts = result.responses.reduce<Record<string, number>>((acc, response) => {
      const role = response.data.q_role;
      if (typeof role === "string") acc[role] = (acc[role] ?? 0) + 1;
      return acc;
    }, {});

    expect(result.responses).toHaveLength(EXAMPLE_RESPONSE_COUNT);
    expect(result.displays).toHaveLength(EXAMPLE_IMPRESSION_ONLY_COUNT);
    expect(result.tagName).toBe(EXAMPLE_AI_GENERATED_TAG_NAME);
    expect(Object.values(roleCounts)).toContain(8);
    expect(Object.values(roleCounts)).not.toEqual([4, 4, 4, 4, 4]);
    expect(mocks.generateOrganizationAIObject).not.toHaveBeenCalled();
  });

  test("generates address and contact info locally in the expected wire format", async () => {
    const survey = makeSurvey([
      {
        ...baseQuestion,
        id: "q_addr",
        type: TSurveyElementTypeEnum.Address,
        addressLine1: { show: true, required: true, placeholder: i18n("Street") },
        addressLine2: { show: false, required: false, placeholder: i18n("") },
        city: { show: true, required: true, placeholder: i18n("City") },
        state: { show: false, required: false, placeholder: i18n("") },
        zip: { show: true, required: false, placeholder: i18n("Zip") },
        country: { show: true, required: true, placeholder: i18n("Country") },
      },
      {
        ...baseQuestion,
        id: "q_contact",
        type: TSurveyElementTypeEnum.ContactInfo,
        firstName: { show: true, required: true, placeholder: i18n("First") },
        lastName: { show: false, required: false, placeholder: i18n("") },
        email: { show: true, required: true, placeholder: i18n("Email") },
        phone: { show: false, required: false, placeholder: i18n("") },
        company: { show: true, required: false, placeholder: i18n("Company") },
      },
    ] as unknown as TSurvey["questions"]);

    const result = await generateExampleResponseDataset({
      survey,
      organizationId: "org_1",
      workspaceId: "workspace_1",
      userId: "user_1",
    });
    const finished = result.responses.find((response) => response.finished);

    expect(finished).toBeDefined();
    if (!finished) throw new Error("Expected at least one finished response");
    expect(finished.data.q_addr).toEqual(["9 Fictional Blvd", "", "Sydney", "", "2000", "AU"]);
    expect(finished.data.q_contact).toEqual(["Jordan", "", "jordan.lee@example.com", "", "Placeholder Co"]);
    expect(mocks.generateOrganizationAIObject).not.toHaveBeenCalled();
  });

  test("fills each form field with text of its input type", async () => {
    const survey = makeSurvey([
      {
        ...baseQuestion,
        id: "q_form",
        type: TSurveyElementTypeEnum.FormFields,
        fields: ["text", "email", "url", "number", "phone"].map((inputType) => ({
          id: inputType,
          label: i18n(inputType),
          required: true,
          inputType,
        })),
      },
    ] as unknown as TSurvey["questions"]);

    const result = await generateExampleResponseDataset({
      survey,
      organizationId: "org_1",
      workspaceId: "workspace_1",
      userId: "user_1",
    });

    expect(result.responses.find(({ finished }) => finished)?.data.q_form).toEqual({
      text: expect.stringMatching(/^\S+ \S+$/),
      email: expect.stringContaining("@example.com"),
      url: "https://example.com",
      number: expect.stringMatching(/^\d$/),
      phone: expect.any(String),
    });
    expect(mocks.generateOrganizationAIObject).not.toHaveBeenCalled();
  });

  test("emits the new dataset contract for drop-offs, metadata, timestamps, displays, and tag", async () => {
    const survey = makeSurvey([
      { ...baseQuestion, id: "q_text", type: TSurveyElementTypeEnum.OpenText },
      { ...baseQuestion, id: "q_rating", type: TSurveyElementTypeEnum.Rating, scale: "number", range: 5 },
    ] as unknown as TSurvey["questions"]);
    mockOpenTextAnswers(survey);

    const result = await generateExampleResponseDataset({
      survey,
      organizationId: "org_1",
      workspaceId: "workspace_1",
      userId: "user_1",
    });
    const finished = result.responses.filter((response) => response.finished);
    const dropped = result.responses.filter((response) => !response.finished);

    expect(finished).toHaveLength(16);
    expect(dropped).toHaveLength(4);
    expect(result.displays).toHaveLength(EXAMPLE_IMPRESSION_ONLY_COUNT);
    for (const response of result.responses) {
      expect(response.meta.source).toBe("example-generation");
      expect(response.meta.userAgent?.browser).toBeTypeOf("string");
      expect(response.createdAt).toBeInstanceOf(Date);
    }
    for (const display of result.displays) {
      expect(display.createdAt).toBeInstanceOf(Date);
    }
  });

  test("locally generates valid answers for the remaining closed-ended element types", async () => {
    const survey = makeSurvey([
      { ...baseQuestion, id: "q_nps", type: TSurveyElementTypeEnum.NPS },
      { ...baseQuestion, id: "q_csat", type: TSurveyElementTypeEnum.CSAT, scale: "number", range: 5 },
      { ...baseQuestion, id: "q_ces", type: TSurveyElementTypeEnum.CES, scale: "number", range: 7 },
      { ...baseQuestion, id: "q_date", type: TSurveyElementTypeEnum.Date, format: "M-d-y" },
      { ...baseQuestion, id: "q_consent", type: TSurveyElementTypeEnum.Consent, label: i18n("I agree") },
      {
        ...baseQuestion,
        id: "q_multi",
        type: TSurveyElementTypeEnum.MultipleChoiceMulti,
        choices: [
          { id: "c1", label: i18n("A") },
          { id: "c2", label: i18n("B") },
          { id: "c3", label: i18n("C") },
        ],
      },
      {
        ...baseQuestion,
        id: "q_rank",
        type: TSurveyElementTypeEnum.Ranking,
        choices: [
          { id: "c1", label: i18n("A") },
          { id: "c2", label: i18n("B") },
          { id: "c3", label: i18n("C") },
        ],
      },
      {
        ...baseQuestion,
        id: "q_matrix",
        type: TSurveyElementTypeEnum.Matrix,
        rows: [
          { id: "r1", label: i18n("Speed") },
          { id: "r2", label: i18n("Price") },
        ],
        columns: [
          { id: "c1", label: i18n("Bad") },
          { id: "c2", label: i18n("Good") },
        ],
      },
      {
        ...baseQuestion,
        id: "q_pic",
        type: TSurveyElementTypeEnum.PictureSelection,
        allowMulti: true,
        choices: [
          { id: "pic_1", imageUrl: "https://example.com/a.png" },
          { id: "pic_2", imageUrl: "https://example.com/b.png" },
        ],
      },
    ] as unknown as TSurvey["questions"]);

    const result = await generateExampleResponseDataset({
      survey,
      organizationId: "org_1",
      workspaceId: "workspace_1",
      userId: "user_1",
    });
    const finished = result.responses.find((response) => response.finished);

    expect(finished).toBeDefined();
    if (!finished) throw new Error("Expected at least one finished response");
    expect(finished.data.q_nps).toBeTypeOf("number");
    expect(finished.data.q_csat).toBeTypeOf("number");
    expect(finished.data.q_ces).toBeTypeOf("number");
    expect(finished.data.q_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(finished.data.q_consent).toBe("accepted");
    expect(Array.isArray(finished.data.q_multi)).toBe(true);
    expect(Array.isArray(finished.data.q_rank)).toBe(true);
    expect((finished.data.q_rank as string[]).slice().sort()).toEqual(["A", "B", "C"]);
    expect(finished.data.q_matrix).toEqual(expect.objectContaining({ Speed: expect.any(String) }));
    expect(Array.isArray(finished.data.q_pic)).toBe(true);
    expect(mocks.generateOrganizationAIObject).not.toHaveBeenCalled();
  });

  test("generateExampleResponses returns only the response rows for compatibility", async () => {
    const survey = makeSurvey([
      { ...baseQuestion, id: "q_rating", type: TSurveyElementTypeEnum.Rating, scale: "number", range: 5 },
    ] as unknown as TSurvey["questions"]);

    const result = await generateExampleResponses({
      survey,
      organizationId: "org_1",
      workspaceId: "workspace_1",
      userId: "user_1",
    });

    expect(result).toHaveLength(EXAMPLE_RESPONSE_COUNT);
  });
});

describe("response language", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    aiTimeoutEnv.multiplier = 1;
  });

  const withLanguages = (survey: TSurvey, languages: TSurvey["languages"]): TSurvey => ({
    ...survey,
    languages,
  });

  const language = (code: string, isDefault: boolean, enabled = true) =>
    ({ default: isDefault, enabled, language: { code } }) as unknown as TSurvey["languages"][number];

  const generate = async (survey: TSurvey) => {
    mockOpenTextAnswers(survey);
    const result = await generateExampleResponseDataset({
      survey,
      organizationId: "org_1",
      workspaceId: "workspace_1",
      userId: "user_1",
    });
    return result.responses.map((response) => response.language);
  };

  const ratingSurvey = () =>
    makeSurvey([
      { ...baseQuestion, id: "q_rating", type: TSurveyElementTypeEnum.Rating, scale: "number", range: 5 },
    ] as unknown as TSurvey["questions"]);

  test("labels every response with a language the survey declares", async () => {
    const survey = withLanguages(ratingSurvey(), [language("en-US", true), language("de-DE", false)]);

    const languages = await generate(survey);

    expect(languages).toHaveLength(EXAMPLE_RESPONSE_COUNT);
    expect(languages.every((code) => code === "en-US" || code === "de-DE")).toBe(true);
  });

  test("uses the default language when it is the survey's only one", async () => {
    const survey = withLanguages(ratingSurvey(), [language("ar-AE", true)]);

    const languages = await generate(survey);

    expect(new Set(languages)).toEqual(new Set(["ar-AE"]));
  });

  test("ignores a disabled language, falling back to the default", async () => {
    const survey = withLanguages(ratingSurvey(), [language("en-US", true), language("fr-FR", false, false)]);

    const languages = await generate(survey);

    expect(new Set(languages)).toEqual(new Set(["en-US"]));
  });

  test("asserts no language for a survey that declares none", async () => {
    const survey = withLanguages(ratingSurvey(), []);

    const languages = await generate(survey);

    expect(new Set(languages)).toEqual(new Set([null]));
  });
});

describe("toExampleResponseInput", () => {
  const createdAt = new Date("2026-05-20T10:00:00Z");

  test("forwards generated metadata into the TResponseInput shape", () => {
    const out = toExampleResponseInput(
      "survey_1",
      "workspace_1",
      {
        data: { q_text: "hello" },
        ttc: { q_text: 4200 },
        finished: true,
        endingId: "ending_1",
        language: "de",
        meta: {
          source: "example-generation",
          userAgent: { browser: "Chrome", device: "desktop", os: "macOS" },
          country: "DE",
        },
        createdAt,
      },
      "display_xyz"
    );

    expect(out).toEqual({
      workspaceId: "workspace_1",
      surveyId: "survey_1",
      finished: true,
      endingId: "ending_1",
      language: "de",
      data: { q_text: "hello" },
      ttc: { q_text: 4200 },
      meta: {
        source: "example-generation",
        userAgent: { browser: "Chrome", device: "desktop", os: "macOS" },
        country: "DE",
      },
      displayId: "display_xyz",
    });
  });

  test("omits displayId key entirely when no display is supplied", () => {
    const out = toExampleResponseInput("survey_1", "workspace_1", {
      data: { q_text: "hello" },
      ttc: { q_text: 4200 },
      finished: true,
      endingId: null,
      language: null,
      meta: { source: "example-generation" },
      createdAt,
    });

    expect(out).not.toHaveProperty("displayId");
  });

  test("buildExampleImpressionTimestamps returns the requested count of past dates", () => {
    const now = Date.now();
    const dates = buildExampleImpressionTimestamps(7);

    expect(dates).toHaveLength(7);
    for (const date of dates) {
      expect(date).toBeInstanceOf(Date);
      expect(date.getTime()).toBeLessThanOrEqual(now);
      expect(date.getTime()).toBeGreaterThan(now - 11 * 24 * 60 * 60 * 1000);
    }
  });
});
