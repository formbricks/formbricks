import {
  baseQuestion,
  getOpenTextRowsFromPrompt,
  i18n,
  makeSurvey,
  openTextAnswersResult,
} from "./__mocks__/example-responses.mock";
import { LEAKY_AI_ERRORS, findPlantedContent } from "@/lib/ai/__mocks__/leaky-ai-errors";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { type TSurvey } from "@formbricks/types/surveys/types";
import { EXAMPLE_RESPONSE_COUNT, generateExampleResponseDataset } from "./example-responses";

// Open-text answers: chunked LLM calls with bounded concurrency, fallback text and error logging.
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

describe("generateExampleResponseDataset open-text answers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    aiTimeoutEnv.multiplier = 1;
  });

  test.each([1, 3])("fills open text at multiplier %i", async (multiplier) => {
    aiTimeoutEnv.multiplier = multiplier;
    const survey = makeSurvey([
      { ...baseQuestion, id: "q_text", type: TSurveyElementTypeEnum.OpenText },
      { ...baseQuestion, id: "q_nps", type: TSurveyElementTypeEnum.NPS },
    ] as unknown as TSurvey["questions"]);
    mockOpenTextAnswers(survey);

    const result = await generateExampleResponseDataset({
      survey,
      organizationId: "org_1",
      workspaceId: "workspace_1",
      userId: "user_1",
    });

    expect(result.responses[4].data.q_text).toBe("Open text answer 4");
    expect(result.responses[4].data.q_nps).toBeTypeOf("number");
    expect(mocks.generateOrganizationAIObject).toHaveBeenCalledTimes(1);
    const call = vi.mocked(mocks.generateOrganizationAIObject).mock.calls[0][0];
    expect(call.organizationId).toBe("org_1");
    expect(call.system).toContain("simulating real survey respondents");
    expect(call.system).toContain("non-empty string");
    expect(call.prompt).toContain("requestedOpenTextAnswers");
    expect(call.prompt).toContain("plannedAnswers");
    expect(call.prompt).toContain("hi");
    expect(call.prompt).not.toContain("Generate 10 diverse example responses");
    expect(call.temperature).toBe(0);
    expect(call.maxOutputTokens).toBe(4096);
    expect(call.timeout).toBe(45_000 * multiplier);
  });

  test("chunks large open-text batches, runs three at once and falls back only for failed chunks", async () => {
    const survey = makeSurvey(
      Array.from({ length: 4 }, (_, index) => ({
        ...baseQuestion,
        id: `q_text_${index + 1}`,
        type: TSurveyElementTypeEnum.OpenText,
        headline: i18n(`Question ${index + 1}`),
      })) as unknown as TSurvey["questions"]
    );
    const providerError = new Error("provider failed");
    let callIndex = 0;
    let inFlight = 0;
    let maxInFlight = 0;

    vi.mocked(mocks.generateOrganizationAIObject).mockImplementation(async (call) => {
      callIndex += 1;
      const thisCall = callIndex;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // Hold each call open briefly so overlapping calls are observable.
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      if (thisCall === 2) throw providerError;

      const rows = getOpenTextRowsFromPrompt(String(call.prompt));
      return {
        object: {
          responses: rows.map((row) => ({
            rowId: row.rowId,
            answers: row.requestedOpenTextAnswers.map(({ elementId }) => ({
              elementId,
              answer: `AI ${row.rowId} ${elementId}`,
            })),
          })),
        },
      };
    });

    const result = await generateExampleResponseDataset({
      survey,
      organizationId: "org_1",
      workspaceId: "workspace_1",
      userId: "user_1",
    });

    expect(mocks.generateOrganizationAIObject).toHaveBeenCalledTimes(4);
    expect(maxInFlight).toBe(3);
    expect(result.responses[2].data.q_text_1).toBe("AI row_2 q_text_1");
    expect(result.responses[7].data.q_text_1).not.toBe("AI row_7 q_text_1");
    expect(result.responses[7].data.q_text_1).toBeTypeOf("string");
    expect(mocks.loggerError).toHaveBeenCalledWith(
      {
        errName: "Error",
        errStack: expect.stringMatching(/^ +at \S.*(?:\n +at \S.*)*$/),
        organizationId: "org_1",
      },
      "Failed to generate open-text example responses with AI; using fallback answers"
    );
  });

  test("uses question-aware fallback text when the LLM omits open-text answers", async () => {
    const survey = makeSurvey([
      {
        ...baseQuestion,
        id: "q_audience",
        type: TSurveyElementTypeEnum.OpenText,
        headline: i18n("What type of people would most benefit from this?"),
      },
      {
        ...baseQuestion,
        id: "q_benefit",
        type: TSurveyElementTypeEnum.OpenText,
        headline: i18n("What is the main benefit you receive from this?"),
      },
      {
        ...baseQuestion,
        id: "q_improve",
        type: TSurveyElementTypeEnum.OpenText,
        headline: i18n("How can we improve this for you?"),
      },
    ] as unknown as TSurvey["questions"]);
    vi.mocked(mocks.generateOrganizationAIObject).mockResolvedValue({
      object: {
        responses: Array.from({ length: EXAMPLE_RESPONSE_COUNT }, (_, index) => ({
          rowId: `row_${index}`,
          answers: [],
        })),
      },
    });

    const result = await generateExampleResponseDataset({
      survey,
      organizationId: "org_1",
      workspaceId: "workspace_1",
      userId: "user_1",
    });
    const finished = result.responses.find((response) => response.finished);

    expect(finished).toBeDefined();
    if (!finished) throw new Error("Expected at least one finished response");
    expect(finished.data.q_audience).not.toBe(finished.data.q_benefit);
    expect(finished.data.q_benefit).not.toBe(finished.data.q_improve);
    expect(finished.data.q_improve).toMatch(/Make|guidance|Tighten|clearer/);
  });

  test("falls back to local open-text answers when the LLM call fails", async () => {
    const survey = makeSurvey([
      { ...baseQuestion, id: "q_text", type: TSurveyElementTypeEnum.OpenText },
    ] as unknown as TSurvey["questions"]);
    const error = new Error("provider failed");
    vi.mocked(mocks.generateOrganizationAIObject).mockRejectedValue(error);

    const result = await generateExampleResponseDataset({
      survey,
      organizationId: "org_1",
      workspaceId: "workspace_1",
      userId: "user_1",
    });

    expect(result.responses).toHaveLength(EXAMPLE_RESPONSE_COUNT);
    expect(result.responses.some((response) => typeof response.data.q_text === "string")).toBe(true);
    expect(mocks.loggerError).toHaveBeenCalledWith(
      {
        errName: "Error",
        errStack: expect.stringMatching(/^ +at \S.*(?:\n +at \S.*)*$/),
        organizationId: "org_1",
      },
      "Failed to generate open-text example responses with AI; using fallback answers"
    );
  });

  // ENG-3720: the prompt carries the survey's questions, and the AI SDK's errors carry the prompt.
  test.each(LEAKY_AI_ERRORS)(
    "logs an open-text call failing with %s without what it carried",
    async (_, build) => {
      const survey = makeSurvey([
        { ...baseQuestion, id: "q_text", type: TSurveyElementTypeEnum.OpenText },
      ] as unknown as TSurvey["questions"]);
      const error = build();
      vi.mocked(mocks.generateOrganizationAIObject).mockRejectedValue(error);

      await generateExampleResponseDataset({
        survey,
        organizationId: "org_1",
        workspaceId: "workspace_1",
        userId: "user_1",
      });

      expect(mocks.loggerError).toHaveBeenCalledWith(
        expect.objectContaining({ errName: error.name, organizationId: "org_1" }),
        "Failed to generate open-text example responses with AI; using fallback answers"
      );
      expect(findPlantedContent(mocks.loggerError.mock.calls)).toBeUndefined();
    }
  );

  test("strips HTML from headlines before sending them to the LLM", async () => {
    const survey = makeSurvey([
      {
        ...baseQuestion,
        id: "q_text",
        type: TSurveyElementTypeEnum.OpenText,
        headline: i18n(
          '<p class="fb-editor-paragraph"><b><strong>How likely are you to shop today?</strong></b></p>'
        ),
      },
    ] as unknown as TSurvey["questions"]);
    mockOpenTextAnswers(survey);

    await generateExampleResponseDataset({
      survey,
      organizationId: "org_1",
      workspaceId: "workspace_1",
      userId: "user_1",
    });

    const call = vi.mocked(mocks.generateOrganizationAIObject).mock.calls[0][0];
    expect(call.prompt).toContain("How likely are you to shop today?");
    expect(call.prompt).not.toContain("fb-editor-paragraph");
    expect(call.prompt).not.toContain("<strong>");
  });

  test("decodes each HTML entity in a headline once, so an escaped entity stays literal text", async () => {
    const survey = makeSurvey([
      {
        ...baseQuestion,
        id: "q_text",
        type: TSurveyElementTypeEnum.OpenText,
        headline: i18n("<p>Is &amp;lt;b&amp;gt; Tom &amp; Jerry&#39;s&nbsp;pick?</p>"),
      },
    ] as unknown as TSurvey["questions"]);
    mockOpenTextAnswers(survey);

    await generateExampleResponseDataset({
      survey,
      organizationId: "org_1",
      workspaceId: "workspace_1",
      userId: "user_1",
    });

    const call = vi.mocked(mocks.generateOrganizationAIObject).mock.calls[0][0];
    expect(call.prompt).toContain("Is &lt;b&gt; Tom & Jerry's pick?");
    expect(call.prompt).not.toContain("<b>");
  });

  test("uses survey-agnostic fallback answers when no keyword branch matches", async () => {
    const survey = makeSurvey([
      {
        ...baseQuestion,
        id: "q_reason",
        type: TSurveyElementTypeEnum.OpenText,
        headline: i18n("What is your primary reason for visiting today?"),
      },
    ] as unknown as TSurvey["questions"]);
    vi.mocked(mocks.generateOrganizationAIObject).mockResolvedValue({
      object: {
        responses: Array.from({ length: EXAMPLE_RESPONSE_COUNT }, (_, index) => ({
          rowId: `row_${index}`,
          answers: [],
        })),
      },
    });

    const result = await generateExampleResponseDataset({
      survey,
      organizationId: "org_1",
      workspaceId: "workspace_1",
      userId: "user_1",
    });

    for (const response of result.responses) {
      const answer = JSON.stringify(response.data.q_reason ?? "");
      // Profile priorities are SaaS-flavoured ("team adoption", "missing features", etc.).
      // Generic surveys (like this purchase-intent one) must not leak those into answers.
      expect(answer).not.toMatch(/team adoption|missing features|reporting|reliability|speed|setup/i);
    }
  });

  test("never ships duplicate open-text answers within a single row", async () => {
    const survey = makeSurvey([
      {
        ...baseQuestion,
        id: "q_reason",
        type: TSurveyElementTypeEnum.OpenText,
        headline: i18n("What is your primary reason for visiting today?"),
      },
      {
        ...baseQuestion,
        id: "q_block",
        type: TSurveyElementTypeEnum.OpenText,
        headline: i18n("What, if anything, is holding you back from making a purchase today?"),
      },
    ] as unknown as TSurvey["questions"]);
    vi.mocked(mocks.generateOrganizationAIObject).mockResolvedValue({
      object: {
        responses: Array.from({ length: EXAMPLE_RESPONSE_COUNT }, (_, index) => ({
          rowId: `row_${index}`,
          answers: [],
        })),
      },
    });

    const result = await generateExampleResponseDataset({
      survey,
      organizationId: "org_1",
      workspaceId: "workspace_1",
      userId: "user_1",
    });

    for (const response of result.responses) {
      expect(response.data.q_reason).not.toEqual(response.data.q_block);
    }
  });
});
