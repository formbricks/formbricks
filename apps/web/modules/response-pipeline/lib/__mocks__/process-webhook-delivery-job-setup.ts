import { vi } from "vitest";
import type { TWebhookDeliveryJobData } from "@formbricks/jobs";

const {
  mockFindFirst,
  mockSurveyFindUnique,
  mockVisibilityReady,
  mockLoggerError,
  mockLoggerInfo,
  mockLoggerWarn,
} = vi.hoisted(() => ({
  mockFindFirst: vi.fn(),
  mockSurveyFindUnique: vi.fn(),
  mockVisibilityReady: vi.fn(() => Promise.resolve(false)),
  mockLoggerError: vi.fn(),
  mockLoggerInfo: vi.fn(),
  mockLoggerWarn: vi.fn(),
}));

vi.mock("@formbricks/database", () => ({
  prisma: { survey: { findUnique: mockSurveyFindUnique }, webhook: { findFirst: mockFindFirst } },
}));

vi.mock("@/lib/authzed/scope-readiness", () => ({ isSurveyVisibilityReady: mockVisibilityReady }));

vi.mock("@formbricks/jobs", () => ({
  UnrecoverableError: class UnrecoverableError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "UnrecoverableError";
    }
  },
}));

vi.mock("@formbricks/logger", () => ({
  logger: { debug: vi.fn(), error: mockLoggerError, info: mockLoggerInfo, warn: mockLoggerWarn },
}));

// Keep the real error classes (the handler classifies by instanceof); replace only the network call.
vi.mock(import("@/modules/integrations/webhooks/lib/send-signed-webhook"), async (importOriginal) => ({
  ...(await importOriginal()),
  sendSignedWebhookRequest: vi.fn(),
}));

vi.mock("@/modules/storage/utils", () => ({
  resolveStorageUrlsInObject: vi.fn((value: unknown) => ({ resolved: value })),
}));

vi.mock("../webhook-delivery-metrics", () => ({
  recordWebhookDeliveryOutcome: vi.fn(),
}));

export const data: TWebhookDeliveryJobData = {
  webhookId: "webhook_123",
  workspaceId: "workspace_123",
  surveyId: "survey_123",
  event: "responseFinished",
  webhookMessageId: "b".repeat(64),
  response: {
    contact: null,
    contactAttributes: null,
    createdAt: new Date("2026-04-08T10:00:00.000Z"),
    data: { answer: "sensitive answer" },
    displayId: null,
    endingId: null,
    finished: true,
    id: "response_123",
    language: null,
    meta: {},
    singleUseId: null,
    surveyId: "survey_123",
    tags: [],
    updatedAt: new Date("2026-04-08T10:00:00.000Z"),
    variables: {},
  },
  survey: {
    name: "Onboarding NPS",
    type: "link",
    status: "inProgress",
    createdAt: new Date("2026-04-01T00:00:00.000Z"),
    updatedAt: new Date("2026-04-07T00:00:00.000Z"),
  },
};

export {
  mockFindFirst,
  mockLoggerError,
  mockLoggerInfo,
  mockLoggerWarn,
  mockSurveyFindUnique,
  mockVisibilityReady,
};
