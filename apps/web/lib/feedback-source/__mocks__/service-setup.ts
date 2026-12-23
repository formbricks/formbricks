import { vi } from "vitest";

vi.mock("@formbricks/database", () => ({
  prisma: {
    feedbackSource: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    feedbackSourceFormbricksMapping: {
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
    feedbackSourceFieldMapping: {
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(),
}));

vi.mock("@formbricks/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

export const ENV_ID = "clxxxxxxxxxxxxxxxx001";
export const FEEDBACK_SOURCE_ID = "clxxxxxxxxxxxxxxxx002";
export const SURVEY_ID = "clxxxxxxxxxxxxxxxx003";
export const FRD_ID = "clxxxxxxxxxxxxxxxx004";
const NOW = new Date("2026-02-24T10:00:00.000Z");

export const mockFeedbackSource = {
  id: FEEDBACK_SOURCE_ID,
  createdAt: NOW,
  updatedAt: NOW,
  name: "Test FeedbackSource",
  type: "formbricks_survey" as const,
  status: "active" as const,
  importMode: "completedOnly" as const,
  workspaceId: ENV_ID,
  feedbackDirectoryId: FRD_ID,
  lastSyncAt: null,
  createdBy: null,
};

export const mockFeedbackSourceWithMappingsFromDb = {
  ...mockFeedbackSource,
  creator: null,
  formbricksMappings: [
    {
      id: "mapping-1",
      createdAt: NOW,
      feedbackSourceId: FEEDBACK_SOURCE_ID,
      workspaceId: ENV_ID,
      surveyId: SURVEY_ID,
      elementId: "el-1",
      hubFieldType: "text",
      customFieldLabel: null,
    },
  ],
  fieldMappings: [],
};

export const mockFeedbackSourceWithMappings = {
  ...mockFeedbackSource,
  creatorName: null,
  formbricksMappings: mockFeedbackSourceWithMappingsFromDb.formbricksMappings,
  fieldMappings: [],
};
