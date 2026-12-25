import { vi } from "vitest";
import type { ApiClient } from "@/lib/api-client";
import type * as offlineStorage from "@/lib/offline-storage";

const apiClientMocks = vi.hoisted(() => ({
  createDisplay: vi.fn<ApiClient["createDisplay"]>(),
  createResponse: vi.fn<ApiClient["createResponse"]>(),
  updateResponse: vi.fn<ApiClient["updateResponse"]>(),
  getResponseIdByDisplayId: vi.fn<ApiClient["getResponseIdByDisplayId"]>(),
}));

const offlineStorageMocks = vi.hoisted(() => ({
  addPendingResponse: vi.fn<typeof offlineStorage.addPendingResponse>(),
  countPendingResponses: vi.fn<typeof offlineStorage.countPendingResponses>(),
  getPendingResponses: vi.fn<typeof offlineStorage.getPendingResponses>(),
  removePendingResponse: vi.fn<typeof offlineStorage.removePendingResponse>(),
  clearSurveyProgress: vi.fn<typeof offlineStorage.clearSurveyProgress>(),
  getSurveyProgress: vi.fn<typeof offlineStorage.getSurveyProgress>(),
  patchSurveyProgressSnapshot: vi.fn<typeof offlineStorage.patchSurveyProgressSnapshot>(),
  saveSurveyProgress: vi.fn<typeof offlineStorage.saveSurveyProgress>(),
}));

vi.mock("@/lib/api-client", () => ({
  ApiClient: function ApiClient() {
    return apiClientMocks;
  },
}));

vi.mock("@/lib/offline-storage", () => ({
  ...offlineStorageMocks,
  countPendingResponsesStrict: offlineStorageMocks.countPendingResponses,
  getPendingResponsesStrict: offlineStorageMocks.getPendingResponses,
  removePendingResponseStrict: offlineStorageMocks.removePendingResponse,
}));

vi.mock("@/lib/use-online-status", () => ({
  useOnlineStatus: () => true,
}));

export const resetSurveyServices = () => {
  vi.clearAllMocks();
  offlineStorageMocks.addPendingResponse.mockResolvedValue(1);
  offlineStorageMocks.countPendingResponses.mockResolvedValue(0);
  offlineStorageMocks.getPendingResponses.mockResolvedValue([]);
  offlineStorageMocks.removePendingResponse.mockResolvedValue(undefined);
  offlineStorageMocks.clearSurveyProgress.mockResolvedValue(undefined);
  offlineStorageMocks.getSurveyProgress.mockResolvedValue(undefined);
  offlineStorageMocks.patchSurveyProgressSnapshot.mockResolvedValue(undefined);
  offlineStorageMocks.saveSurveyProgress.mockResolvedValue(undefined);
  apiClientMocks.createDisplay.mockResolvedValue({ ok: true, data: { id: "display-created" } });
  apiClientMocks.createResponse.mockResolvedValue({
    ok: true,
    data: { id: "response-created", quotaFull: false },
  });
  apiClientMocks.updateResponse.mockResolvedValue({ ok: true, data: { quotaFull: false } });
  apiClientMocks.getResponseIdByDisplayId.mockResolvedValue({ ok: true, data: { responseId: null } });
};

export { apiClientMocks, offlineStorageMocks };
