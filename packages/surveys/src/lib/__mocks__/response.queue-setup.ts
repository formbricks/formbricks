import { afterAll, beforeAll, vi } from "vitest";
import { TResponseUpdate } from "@formbricks/types/responses";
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
  addPendingResponse: vi.fn().mockResolvedValue(1),
  countPendingResponsesStrict: vi.fn().mockResolvedValue(0),
  getPendingResponsesStrict: vi.fn().mockResolvedValue([]),
  getSurveyProgress: vi.fn().mockResolvedValue(undefined),
  removePendingResponseStrict: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../api-client", () => ({
  ApiClient: vi.fn(function ApiClient() {
    return {
      updateResponse: vi.fn(),
      createResponse: vi.fn(),
    };
  }),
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
  restoredFromProgress: false,
  responseOwnerUnproven: false,
  shouldCreateResponseFromState: false,
  responseAcc: { finished: false, data: {}, ttc: {}, variables: {} },
  updateResponseId: vi.fn(),
  updateDisplayId: vi.fn(),
  updateUserId: vi.fn(),
  updateContactId: vi.fn(),
  enableBootstrapResponseCreate: vi.fn(),
  disableBootstrapResponseCreate: vi.fn(),
  accumulateResponse: vi.fn(),
  isResponseFinished: vi.fn(),
  clear: vi.fn(),
  copy: vi.fn(),
  setSurveyId: vi.fn(),
});

export const getConfig = (overrides = {}) => ({
  appUrl: "http://localhost",
  workspaceId: "ws1",
  retryAttempts: 2,
  setSurveyState: vi.fn(),
  onResponseSendingFailed: vi.fn(),
  onResponseSendingFinished: vi.fn(),
  ...overrides,
});

export const responseUpdate: TResponseUpdate = {
  data: { foo: "bar" },
  hiddenFields: {},
  finished: true,
};

export const flushPromises = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
