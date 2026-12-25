import { afterAll, beforeAll, vi } from "vitest";
import { TResponseUpdate } from "@formbricks/types/responses";
import type { ApiClient } from "../api-client";
import type * as offlineStorage from "../offline-storage";
import type { QueueConfig } from "../response-queue-state";
import { SurveyState } from "../survey-state";

// Suppress noisy console output from retry logic during tests
beforeAll(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterAll(() => {
  vi.restoreAllMocks();
});

vi.mock("../offline-storage", () => ({
  addPendingResponse: vi.fn<typeof offlineStorage.addPendingResponse>().mockResolvedValue(1),
  countPendingResponsesStrict: vi
    .fn<typeof offlineStorage.countPendingResponsesStrict>()
    .mockResolvedValue(0),
  getPendingResponsesStrict: vi.fn<typeof offlineStorage.getPendingResponsesStrict>().mockResolvedValue([]),
  getSurveyProgress: vi.fn<typeof offlineStorage.getSurveyProgress>().mockResolvedValue(undefined),
  removePendingResponseStrict: vi
    .fn<typeof offlineStorage.removePendingResponseStrict>()
    .mockResolvedValue(undefined),
}));

vi.mock("../api-client", () => ({
  ApiClient: class {
    updateResponse = vi.fn<ApiClient["updateResponse"]>();
    createResponse = vi.fn<ApiClient["createResponse"]>();
  },
}));

export const getSurveyState: () => SurveyState = () => ({
  responseId: null,
  displayId: "display1",
  userId: "user1",
  contactId: "contact1",
  surveyId: "survey1",
  singleUseId: "single1",
  pinAuthToken: null,
  inviteToken: null,
  distributionId: null,
  requestContinueKey: false,
  restoredFromProgress: false,
  responseOwnerUnproven: false,
  shouldCreateResponseFromState: false,
  responseAcc: { finished: false, data: {}, ttc: {}, variables: {} },
  updateResponseId: vi.fn<SurveyState["updateResponseId"]>(),
  updateDisplayId: vi.fn<SurveyState["updateDisplayId"]>(),
  updateUserId: vi.fn<SurveyState["updateUserId"]>(),
  updateContactId: vi.fn<SurveyState["updateContactId"]>(),
  enableBootstrapResponseCreate: vi.fn<SurveyState["enableBootstrapResponseCreate"]>(),
  disableBootstrapResponseCreate: vi.fn<SurveyState["disableBootstrapResponseCreate"]>(),
  accumulateResponse: vi.fn<SurveyState["accumulateResponse"]>(),
  isResponseFinished: vi.fn<SurveyState["isResponseFinished"]>(),
  clear: vi.fn<SurveyState["clear"]>(),
  copy: vi.fn<SurveyState["copy"]>(),
  setSurveyId: vi.fn<SurveyState["setSurveyId"]>(),
});

export const getConfig = (overrides: Partial<QueueConfig> = {}) => ({
  appUrl: "http://localhost",
  workspaceId: "ws1",
  retryAttempts: 2,
  setSurveyState: vi.fn<NonNullable<QueueConfig["setSurveyState"]>>(),
  onResponseSendingFailed: vi.fn<NonNullable<QueueConfig["onResponseSendingFailed"]>>(),
  onResponseSendingFinished: vi.fn<NonNullable<QueueConfig["onResponseSendingFinished"]>>(),
  ...overrides,
});

export const responseUpdate: TResponseUpdate = {
  data: { foo: "bar" },
  hiddenFields: {},
  finished: true,
};

export const flushPromises = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
