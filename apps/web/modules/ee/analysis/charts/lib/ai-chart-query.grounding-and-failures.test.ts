import { aiTimeoutEnv, mocks } from "./__mocks__/ai-chart-query-setup";
import { LEAKY_AI_ERRORS, findPlantedContent } from "@/lib/ai/__mocks__/leaky-ai-errors";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { InvalidInputError } from "@formbricks/types/errors";
import { ZAIQueryResponse, buildAIQueryResponseSchema, generateAIChartQuery } from "./ai-chart-query.server";

describe("generateAIChartQuery", () => {
  beforeEach(() => {
    aiTimeoutEnv.multiplier = 1;
    vi.clearAllMocks();
    mocks.getAIDataProfile.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("requires the model to state whether the prompt is answerable", () => {
    const result = ZAIQueryResponse.safeParse({
      name: null,
      measures: ["FeedbackRecords.count"],
      dimensions: null,
      timeDimensions: null,
      chartType: "bar",
      filters: null,
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["answerable"]);
  });

  test("does not convert provider failures", async () => {
    const providerError = new Error("billing disabled");
    mocks.generateOrganizationAIObject.mockRejectedValueOnce(providerError);

    await expect(
      generateAIChartQuery({
        organizationId: "organization-1",
        workspaceId: "workspace-1",
        feedbackDirectoryId: "directory-1",
        userId: "user-1",
        prompt: "anything",
      })
    ).rejects.toBe(providerError);
  });

  // ENG-3720: a rejection from here reaches the route wrapper, which writes a thrown error whole
  // to the logs and to Sentry — and an AI SDK error carries the user's question and the model's answer.
  test.each(LEAKY_AI_ERRORS)("rethrows a failure with %s without what the call carried", async (_, build) => {
    mocks.generateOrganizationAIObject.mockRejectedValueOnce(build());

    const rejection = await generateAIChartQuery({
      organizationId: "organization-1",
      workspaceId: "workspace-1",
      feedbackDirectoryId: "directory-1",
      userId: "user-1",
      prompt: "anything",
    }).catch((thrown: unknown) => thrown);

    expect(rejection).toBeInstanceOf(Error);
    expect(findPlantedContent(rejection)).toBeUndefined();
  });

  // What the user sees: a non-Error rejection is not their prompt's fault, so it must not become the
  // "could not be converted" prompt error — it stays an unexpected failure. And since the action client
  // logs and reports that failure whole, it arrives redacted rather than as the raw value.
  test("does not turn a non-Error rejection into a prompt error, and redacts it", async () => {
    mocks.generateOrganizationAIObject.mockRejectedValueOnce({ error: { message: "string failure" } });

    const rejection = await generateAIChartQuery({
      organizationId: "organization-1",
      workspaceId: "workspace-1",
      feedbackDirectoryId: "directory-1",
      userId: "user-1",
      prompt: "anything",
    }).catch((thrown: unknown) => thrown);

    expect(rejection).not.toBeInstanceOf(InvalidInputError);
    expect(rejection).toMatchObject({ name: "RedactedAIError", originalName: "object" });
    expect(JSON.stringify(rejection)).not.toContain("string failure");
    expect((rejection as Error).message).not.toContain("string failure");
  });

  test("puts the directory's real sources and questions in the system prompt", async () => {
    mocks.getAIDataProfile.mockResolvedValue({
      totalRecords: 42,
      sources: [{ name: "Web widget prod", type: "link" }],
      questions: [{ label: "How happy are you?", fieldType: "rating" }],
      languages: ["en"],
      fieldTypes: ["rating"],
      earliestMonth: "2026-01",
      latestMonth: "2026-09",
      truncated: { sources: false, questions: false, languages: false },
    });
    mocks.generateOrganizationAIObject.mockResolvedValueOnce({
      object: {
        answerable: true,
        name: null,
        measures: ["FeedbackRecords.count"],
        dimensions: null,
        timeDimensions: null,
        chartType: "bar",
        filters: null,
      },
    });

    await generateAIChartQuery({
      organizationId: "organization-1",
      workspaceId: "workspace-1",
      feedbackDirectoryId: "directory-1",
      userId: "user-1",
      prompt: "responses by source",
    });

    const { system } = mocks.generateOrganizationAIObject.mock.calls[0][0];
    expect(system).toContain("schema context");
    expect(system).toContain("Web widget prod");
    expect(system).toContain("How happy are you?");
  });

  test("turns an explicit window into the tuple the builder reads as a custom range", async () => {
    mocks.generateOrganizationAIObject.mockResolvedValueOnce({
      object: {
        answerable: true,
        name: null,
        measures: ["FeedbackRecords.count"],
        dimensions: null,
        timeDimensions: [
          {
            dimension: "FeedbackRecords.collectedAt",
            granularity: "month",
            dateRangePreset: null,
            dateRangeStart: "2026-08-01",
            dateRangeEnd: "2026-09-30",
          },
        ],
        chartType: "area",
        filters: null,
      },
    });

    const result = await generateAIChartQuery({
      organizationId: "organization-1",
      workspaceId: "workspace-1",
      feedbackDirectoryId: "directory-1",
      userId: "user-1",
      prompt: "responses in August and September",
    });

    // A tuple, never a string: parseQueryToState lifts this into two Dates and the date-range
    // select shows Custom Range, instead of rendering the raw value as its own dropdown entry.
    expect(result.query.timeDimensions).toEqual([
      {
        dimension: "FeedbackRecords.collectedAt",
        granularity: "month",
        dateRange: ["2026-08-01", "2026-09-30"],
      },
    ]);
  });

  test("drops a date range the model could not express in the fields it was given", async () => {
    mocks.generateOrganizationAIObject.mockResolvedValueOnce({
      object: {
        answerable: true,
        name: null,
        measures: ["FeedbackRecords.count"],
        dimensions: null,
        timeDimensions: [
          {
            dimension: "FeedbackRecords.collectedAt",
            granularity: null,
            dateRangePreset: null,
            dateRangeStart: "2026-08-01T00:00:00.000Z/2026-09-30T23:59:59.999Z",
            dateRangeEnd: null,
          },
        ],
        chartType: "bar",
        filters: null,
      },
    });

    const result = await generateAIChartQuery({
      organizationId: "organization-1",
      workspaceId: "workspace-1",
      feedbackDirectoryId: "directory-1",
      userId: "user-1",
      prompt: "responses in August and September",
    });

    expect(result.query.timeDimensions).toEqual([{ dimension: "FeedbackRecords.collectedAt" }]);
  });

  test("falls back to the schema-only prompt when the directory cannot be profiled", async () => {
    mocks.getAIDataProfile.mockResolvedValue(null);
    mocks.generateOrganizationAIObject.mockResolvedValueOnce({
      object: {
        answerable: true,
        name: null,
        measures: ["FeedbackRecords.count"],
        dimensions: null,
        timeDimensions: null,
        chartType: "bar",
        filters: null,
      },
    });

    await generateAIChartQuery({
      organizationId: "organization-1",
      workspaceId: "workspace-1",
      feedbackDirectoryId: "directory-1",
      userId: "user-1",
      prompt: "responses by source",
    });

    expect(mocks.generateOrganizationAIObject.mock.calls[0][0].system).toBe("schema context");
  });
});

describe("AI chart generation for one dataset (ENG-6893, ENG-6894)", () => {
  const dataset = {
    embeddedFields: [{ name: "FeedbackRecords.ed_area_manager_1a2b3c4d", key: "Area Manager" }],
    answerQuestions: [
      {
        id: "q_delivery",
        label: "How was delivery?",
        kind: "choice" as const,
        options: [{ value: "opt_late", label: "Late" }],
      },
    ],
  };
  const output = (filters: unknown, dimensions: unknown = null) => ({
    answerable: true,
    name: null,
    measures: ["FeedbackRecords.npsScore"],
    dimensions,
    timeDimensions: null,
    chartType: "big_number",
    filters,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAIDataProfile.mockResolvedValue(null);
  });

  test("offers the dataset's embedded fields and the answer filter, and no other dataset's", () => {
    const schema = buildAIQueryResponseSchema(dataset);
    const answerRule = {
      member: "FeedbackRecords.answer",
      operator: "equals",
      values: ["q_delivery:opt_late"],
    };

    expect(schema.safeParse(output([answerRule], ["FeedbackRecords.ed_area_manager_1a2b3c4d"])).success).toBe(
      true
    );
    expect(schema.safeParse(output(null, ["FeedbackRecords.ed_other_99999999"])).success).toBe(false);
    expect(ZAIQueryResponse.safeParse(output([answerRule])).success).toBe(false);
    expect(buildAIQueryResponseSchema({ embeddedFields: [] }).safeParse(output([answerRule])).success).toBe(
      false
    );
  });

  test("offers the topic fields only for a dataset with current topics (ENG-6989)", () => {
    const topicFilter = { member: "FeedbackRecords.responseTopic", operator: "equals", values: ["Billing"] };
    const withTopics = buildAIQueryResponseSchema({
      embeddedFields: [],
      topics: { status: "active", labels: { topics: ["Billing"], subtopics: [] } },
    });

    expect(withTopics.safeParse(output([topicFilter], ["FeedbackRecords.subtopic"])).success).toBe(true);
    for (const dataset of [
      { embeddedFields: [] },
      { embeddedFields: [], topics: { status: "inactive" as const } },
    ]) {
      const schema = buildAIQueryResponseSchema(dataset);
      expect(schema.safeParse(output([topicFilter])).success).toBe(false);
      expect(schema.safeParse(output(null, ["FeedbackRecords.topic"])).success).toBe(false);
    }
  });

  test("turns 'NPS when delivery was late' into an answer rule the query keeps", async () => {
    mocks.generateOrganizationAIObject.mockResolvedValueOnce({
      object: output([
        { member: "FeedbackRecords.fieldType", operator: "equals", values: ["nps"] },
        { member: "FeedbackRecords.answer", operator: "equals", values: ["q_delivery:opt_late"] },
      ]),
    });

    const result = await generateAIChartQuery({
      organizationId: "organization-1",
      workspaceId: "workspace-1",
      feedbackDirectoryId: "directory-1",
      userId: "user-1",
      prompt: "NPS when delivery was late",
      dataset,
    });

    expect(result.query.filters).toEqual([
      { member: "FeedbackRecords.fieldType", operator: "equals", values: ["nps"] },
      { member: "FeedbackRecords.answer", operator: "equals", values: ["q_delivery:opt_late"] },
    ]);
  });
});
