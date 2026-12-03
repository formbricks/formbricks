import { cleanup, fireEvent, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildSurvey, i18n, navButton, renderSurvey, screen } from "./__fixtures__/rendered-survey";

/**
 * Pre-select answer (ENG-7437) with offline progress: the pre-selection state is saved with the
 * progress and read back when the survey resumes, so a resumed respondent sees what the rules that
 * already ran pre-selected. Real survey tree; only storage and the API are mocked.
 */

const storage = vi.hoisted(() => ({
  addPendingResponse: vi.fn(),
  countPendingResponses: vi.fn(),
  getPendingResponses: vi.fn(),
  removePendingResponse: vi.fn(),
  clearSurveyProgress: vi.fn(),
  getSurveyProgress: vi.fn(),
  patchSurveyProgressSnapshot: vi.fn(),
  saveSurveyProgress: vi.fn(),
}));

const api = vi.hoisted(() => ({
  createDisplay: vi.fn(),
  createResponse: vi.fn(),
  updateResponse: vi.fn(),
  getResponseIdByDisplayId: vi.fn(),
}));

vi.mock("@/lib/api-client", () => ({
  ApiClient: vi.fn(function ApiClient() {
    return api;
  }),
}));

vi.mock("@/lib/offline-storage", () => ({
  ...storage,
  countPendingResponsesStrict: storage.countPendingResponses,
  getPendingResponsesStrict: storage.getPendingResponses,
  removePendingResponseStrict: storage.removePendingResponse,
}));

vi.mock("@/lib/use-online-status", () => ({ useOnlineStatus: () => true }));

beforeEach(() => {
  vi.clearAllMocks();
  storage.addPendingResponse.mockResolvedValue(1);
  storage.countPendingResponses.mockResolvedValue(0);
  storage.getPendingResponses.mockResolvedValue([]);
  storage.removePendingResponse.mockResolvedValue(undefined);
  storage.clearSurveyProgress.mockResolvedValue(undefined);
  storage.getSurveyProgress.mockResolvedValue(null);
  storage.patchSurveyProgressSnapshot.mockResolvedValue(undefined);
  storage.saveSurveyProgress.mockResolvedValue(undefined);
  api.createDisplay.mockResolvedValue({ ok: true, data: { id: "display-created" } });
  api.createResponse.mockResolvedValue({ ok: true, data: { id: "response-created" } });
  api.updateResponse.mockResolvedValue({ ok: true, data: { quotaFull: false } });
  api.getResponseIdByDisplayId.mockResolvedValue({ ok: true, data: { responseId: null } });
});

afterEach(() => {
  cleanup();
});

const REASON = "Why are you here?";
const DETAILS = "Anything to add?";

const textQuestion = (id: string, headline: string) => ({
  id,
  type: "openText",
  headline: i18n(headline),
  required: false,
  inputType: "text",
  charLimit: { enabled: false },
});

const preselectDetails = {
  id: "preselectaction000000001",
  objective: "preselectAnswer",
  target: "details",
  value: { type: "static", value: "pre" },
};

/** Reason on the first page (`block-0`), Details on the second (`block-1`). */
const survey = (() => {
  const built = buildSurvey({
    blocks: [[textQuestion("reason", REASON)], [textQuestion("details", DETAILS)]],
  });
  built.blocks[0].logic = [
    {
      id: "rule000000000000000001",
      conditions: { id: "alwaysgroup0000000000001", connector: "and", conditions: [] },
      actions: [preselectDetails],
    },
  ] as (typeof built.blocks)[number]["logic"];
  return built;
})();

const online = {
  isPreviewMode: false,
  offlineSupport: true,
  appUrl: "http://localhost:3000",
  workspaceId: "ws1234567890123456789012",
};

const field = async (headline: string): Promise<HTMLInputElement> => {
  const label = (await screen.findAllByText(headline))[0];
  const input = label.closest("form")?.querySelector<HTMLInputElement>("input, textarea");
  if (!input) throw new Error(`no field for "${headline}"`);
  return input;
};

describe("Pre-select answer with offline progress", () => {
  test("the progress saved on submit carries what the rules pre-selected", async () => {
    renderSurvey(survey, online);

    fireEvent.input(await field(REASON), { target: { value: "why not" } });
    fireEvent.click(navButton("common.next"));

    await waitFor(() =>
      expect(storage.saveSurveyProgress).toHaveBeenCalledWith(
        expect.objectContaining({
          preselections: expect.objectContaining({ pending: { details: preselectDetails.value } }) as unknown,
        })
      )
    );
  });

  test("a pre-selection on a page the respondent jumps over is never stored as an answer", async () => {
    // The first page's rule pre-selects Details and jumps straight to the ending, past its page.
    const jumping = structuredClone(survey);
    jumping.blocks[0].logic = [
      {
        id: "rule000000000000000001",
        conditions: { id: "alwaysgroup0000000000001", connector: "and", conditions: [] },
        actions: [
          preselectDetails,
          { id: "jumpaction00000000000001", objective: "jumpToBlock", target: survey.endings[0].id },
        ],
      },
    ] as (typeof jumping.blocks)[number]["logic"];

    renderSurvey(jumping, online);
    fireEvent.input(await field(REASON), { target: { value: "why not" } });
    fireEvent.click(navButton("common.next"));

    await waitFor(() =>
      expect(api.createResponse).toHaveBeenCalledWith(
        expect.objectContaining({ finished: true, data: { reason: "why not" } })
      )
    );
  });

  test("a resumed survey opens the saved page with the pre-selection the saved state still holds", async () => {
    storage.getSurveyProgress.mockResolvedValue({
      surveyId: survey.id,
      blockId: "block-1",
      responseData: { reason: "why not" },
      ttc: { reason: 100 },
      currentVariables: {},
      history: ["block-0"],
      selectedLanguage: "default",
      preselections: {
        pending: { details: { type: "static", value: "restored" } },
        applied: {},
        steps: [{ pending: {}, added: ["details"], opened: [] }],
      },
      surveyStateSnapshot: {
        responseId: null,
        displayId: "display1234567890123456789",
        surveyId: survey.id,
        singleUseId: null,
        userId: null,
        contactId: null,
        responseAcc: { finished: false, data: { reason: "why not" }, ttc: { reason: 100 }, variables: {} },
      },
      updatedAt: Date.now(),
    });

    renderSurvey(survey, online);

    await waitFor(async () => expect((await field(DETAILS)).value).toBe("restored"));
  });
});
