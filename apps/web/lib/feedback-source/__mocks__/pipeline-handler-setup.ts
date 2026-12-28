import { vi } from "vitest";
import { TFeedbackSourceWithMappings } from "@formbricks/types/feedback-source";
import { TResponse } from "@formbricks/types/responses";
import { TSurvey } from "@formbricks/types/surveys/types";

vi.mock("server-only", () => ({}));

export const mockCreateFeedbackRecordsBatch =
  vi.fn<
    (...args: Parameters<typeof import("@/modules/hub").createFeedbackRecordsBatch>) => Promise<unknown>
  >();
// reconcile.ts reaches for these two on the 409 path. Without them in the mock the whole path
// throws "not a function" the moment a conflict appears, which is exactly the case ENG-2058 adds.
export const mockListFeedbackRecords =
  vi.fn<(...args: Parameters<typeof import("@/modules/hub").listFeedbackRecords>) => Promise<unknown>>();
export const mockUpdateFeedbackRecord =
  vi.fn<(...args: Parameters<typeof import("@/modules/hub").updateFeedbackRecord>) => Promise<unknown>>();

vi.mock("@/modules/hub", () => ({
  createFeedbackRecordsBatch: (...args: Parameters<typeof mockCreateFeedbackRecordsBatch>) =>
    mockCreateFeedbackRecordsBatch(...args),
  listFeedbackRecords: (...args: Parameters<typeof mockListFeedbackRecords>) =>
    mockListFeedbackRecords(...args),
  updateFeedbackRecord: (...args: Parameters<typeof mockUpdateFeedbackRecord>) =>
    mockUpdateFeedbackRecord(...args),
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("../service", () => ({
  getFeedbackSourcesBySurveyId: vi.fn(),
  updateFeedbackSource: vi.fn(),
}));

vi.mock("../transform", () => ({
  transformResponseToFeedbackRecords: vi.fn(),
}));

export const { getFeedbackSourcesBySurveyId, updateFeedbackSource } = await import("../service");
export const { transformResponseToFeedbackRecords } = await import("../transform");
export const { handleFeedbackSourcePipeline } = await import("../pipeline-handler");

export const mockResponse = {
  id: "resp-1",
  createdAt: new Date("2026-02-24T10:00:00.000Z"),
  surveyId: "survey-1",
  data: { "el-1": "answer" },
} as unknown as TResponse;

export const mockSurvey = {
  id: "survey-1",
  name: "Test Survey",
  blocks: [{ id: "block-1", name: "Block", elements: [{ id: "el-1", headline: { default: "Question?" } }] }],
} as unknown as TSurvey;

export function createFeedbackSource(
  overrides: Partial<Pick<TFeedbackSourceWithMappings, "id" | "formbricksMappings" | "importMode">> = {}
): TFeedbackSourceWithMappings {
  return {
    id: "conn-1",
    createdAt: new Date(),
    updatedAt: new Date(),
    name: "Test FeedbackSource",
    type: "formbricks_survey",
    status: "active",
    importMode: "completedOnly",
    elementScope: "specific" as const,
    workspaceId: "env-1",
    feedbackDirectoryId: "frd-1",
    lastSyncAt: null,
    createdBy: null,
    formbricksMappings: [
      {
        id: "map-1",
        createdAt: new Date(),
        feedbackSourceId: "conn-1",
        workspaceId: "env-1",
        surveyId: "survey-1",
        elementId: "el-1",
        hubFieldType: "rating",
        customFieldLabel: null,
      },
    ],
    fieldMappings: [],
    ...overrides,
  };
}

export const oneFeedbackRecord = [
  {
    field_id: "el-1",
    field_type: "rating" as const,
    source_type: "formbricks_survey",
    source_id: "survey-1",
    source_name: "Test Survey",
    field_label: "Question?",
    value_number: 5,
    collected_at: "2026-02-24T10:00:00.000Z",
  },
];

export const noConfigError = {
  status: 0,
  message: "HUB_API_KEY is not set; Hub integration is disabled.",
  detail: "HUB_API_KEY is not set; Hub integration is disabled.",
};

/**
 * Runs the pipeline to completion with fake timers, so the retry backoff costs no wall-clock time.
 * `runAllTimersAsync` keeps flushing until no timer is left, which covers every backoff step.
 */
export const runPipeline = async () => {
  const run = handleFeedbackSourcePipeline(mockResponse, mockSurvey, "env-1");
  await vi.runAllTimersAsync();
  return await run;
};

export const resetPipelineHandlerMocks = () => {
  vi.clearAllMocks();
  mockCreateFeedbackRecordsBatch.mockReset();
  mockListFeedbackRecords.mockReset();
  mockUpdateFeedbackRecord.mockReset();
  vi.useFakeTimers();
};
