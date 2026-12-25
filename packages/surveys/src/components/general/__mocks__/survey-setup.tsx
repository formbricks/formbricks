import { vi } from "vitest";

const apiClientMocks = vi.hoisted(() => ({
  createDisplay: vi.fn(),
  createResponse: vi.fn(),
  updateResponse: vi.fn(),
  getResponseIdByDisplayId: vi.fn(),
}));

const offlineStorageMocks = vi.hoisted(() => ({
  addPendingResponse: vi.fn(),
  countPendingResponses: vi.fn(),
  getPendingResponses: vi.fn(),
  removePendingResponse: vi.fn(),
  clearSurveyProgress: vi.fn(),
  getSurveyProgress: vi.fn(),
  patchSurveyProgressSnapshot: vi.fn(),
  saveSurveyProgress: vi.fn(),
}));

vi.mock("@/lib/api-client", () => ({
  ApiClient: vi.fn(function ApiClient() {
    return apiClientMocks;
  }),
}));

vi.mock("@/lib/offline-storage", () => ({
  addPendingResponse: offlineStorageMocks.addPendingResponse,
  countPendingResponses: offlineStorageMocks.countPendingResponses,
  countPendingResponsesStrict: offlineStorageMocks.countPendingResponses,
  getPendingResponses: offlineStorageMocks.getPendingResponses,
  getPendingResponsesStrict: offlineStorageMocks.getPendingResponses,
  removePendingResponse: offlineStorageMocks.removePendingResponse,
  removePendingResponseStrict: offlineStorageMocks.removePendingResponse,
  clearSurveyProgress: offlineStorageMocks.clearSurveyProgress,
  getSurveyProgress: offlineStorageMocks.getSurveyProgress,
  patchSurveyProgressSnapshot: offlineStorageMocks.patchSurveyProgressSnapshot,
  saveSurveyProgress: offlineStorageMocks.saveSurveyProgress,
}));

vi.mock("@/lib/use-online-status", () => ({
  useOnlineStatus: () => true,
}));

vi.mock("@/lib/recall", () => ({
  parseRecallInformation: (element: unknown) => element,
}));

vi.mock("@/components/general/block-conditional", () => ({
  BlockConditional: ({ block, onSubmit, onBack, isFirstBlock }: any) => (
    <>
      <button
        data-testid={`submit-${block.id}`}
        onClick={() =>
          onSubmit(
            { [block.elements[0].id]: `${block.id}-answer` },
            {
              [block.elements[0].id]: 123,
            }
          )
        }>
        Submit {block.id}
      </button>
      {/* The real card hides Back on the first block it is told about. */}
      <button
        data-testid={`back-${block.id}`}
        data-first-block={String(!!isFirstBlock)}
        onClick={() => onBack()}>
        Back {block.id}
      </button>
    </>
  ),
}));

vi.mock("@/components/wrappers/stacked-cards-container", () => {
  // Mirrors the real container's index math: a `currentBlockId` that is not a block — an ending id,
  // the "end" sentinel, or a block deleted since progress was saved — maps past the end of the
  // array. The card before the current one is also rendered with live controls. The real container
  // makes that card inert (`pointerEvents: "none"`) and simple layouts do not mount it, so clicking
  // it here is a synthetic way to call the handlers from an off-block position, not a respondent
  // interaction.
  const resolveBlockIndex = (survey: any, currentBlockId: string): number => {
    if (currentBlockId === "start") return -1;
    const blockIndex = survey.blocks.findIndex((block: any) => block.id === currentBlockId);
    return blockIndex === -1 ? survey.blocks.length : blockIndex;
  };

  return {
    StackedCardsContainer: ({ currentBlockId, getCardContent, survey }: any) => {
      const blockIndex = resolveBlockIndex(survey, currentBlockId);
      return (
        <div data-testid="survey-root">
          {getCardContent(blockIndex, 0)}
          {blockIndex > 0 ? getCardContent(blockIndex - 1, 1) : null}
        </div>
      );
    },
  };
});

vi.mock("@/components/wrappers/auto-close-wrapper", () => ({
  AutoCloseWrapper: ({ children }: any) => <>{children}</>,
}));

vi.mock("@/components/general/ending-card", () => ({
  EndingCard: () => <div data-testid="ending-card">Ending</div>,
}));

vi.mock("@/components/general/welcome-card", () => ({
  WelcomeCard: () => <div data-testid="welcome-card">Welcome</div>,
}));

vi.mock("@/components/general/error-component", () => ({
  ErrorComponent: () => <div>Error</div>,
}));

vi.mock("@/components/general/response-error-component", () => ({
  ResponseErrorComponent: () => <div>Response Error</div>,
}));

vi.mock("@/components/general/formbricks-branding", () => ({
  FormbricksBranding: () => null,
}));

vi.mock("@/components/general/language-switch", () => ({
  LanguageSwitch: () => null,
}));

vi.mock("@/components/general/progress-bar", () => ({
  ProgressBar: () => null,
}));

vi.mock("@/components/general/recaptcha-branding", () => ({
  RecaptchaBranding: () => null,
}));

vi.mock("@/components/general/survey-close-button", () => ({
  SurveyCloseButton: () => null,
}));

export const resetSurveyMocks = () => {
  vi.clearAllMocks();
  offlineStorageMocks.addPendingResponse.mockResolvedValue(1);
  offlineStorageMocks.countPendingResponses.mockResolvedValue(0);
  offlineStorageMocks.getPendingResponses.mockResolvedValue([]);
  offlineStorageMocks.removePendingResponse.mockResolvedValue(undefined);
  offlineStorageMocks.clearSurveyProgress.mockResolvedValue(undefined);
  offlineStorageMocks.patchSurveyProgressSnapshot.mockResolvedValue(undefined);
  offlineStorageMocks.saveSurveyProgress.mockResolvedValue(undefined);
  apiClientMocks.createDisplay.mockResolvedValue({ ok: true, data: { id: "display-created" } });
  apiClientMocks.createResponse.mockResolvedValue({ ok: true, data: { id: "response-created" } });
  apiClientMocks.updateResponse.mockResolvedValue({ ok: true, data: { quotaFull: false } });
  apiClientMocks.getResponseIdByDisplayId.mockResolvedValue({ ok: true, data: { responseId: null } });
  window.parent.postMessage = vi.fn();
};

export { apiClientMocks, offlineStorageMocks };
