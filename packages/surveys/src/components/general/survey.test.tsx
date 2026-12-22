import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { baseSurvey, flowSurvey, makeProgress, markingSurvey, startRule } from "./__fixtures__/survey-flow";
import { Survey } from "./survey";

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

const renderSurvey = () =>
  render(
    <Survey
      appUrl="http://localhost:3000"
      workspaceId="ws1234567890123456789012"
      survey={baseSurvey}
      styling={{} as any}
      isBrandingEnabled={false}
      languageCode="en"
      offlineSupport
      isSpamProtectionEnabled={false}
    />
  );

const resetSurveyMocks = () => {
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

describe("Survey offline restore", () => {
  beforeEach(resetSurveyMocks);

  afterEach(() => {
    cleanup();
  });

  test("recovers responseId from displayId and continues on the update path", async () => {
    offlineStorageMocks.getSurveyProgress.mockResolvedValue(makeProgress());
    apiClientMocks.getResponseIdByDisplayId.mockResolvedValue({
      ok: true,
      data: { responseId: "response-recovered" },
    });

    renderSurvey();

    await waitFor(() => {
      expect(apiClientMocks.getResponseIdByDisplayId).toHaveBeenCalledWith("display1234567890123456789");
    });

    fireEvent.click(await screen.findByTestId("submit-block-2"));

    await waitFor(() => {
      expect(apiClientMocks.updateResponse).toHaveBeenCalledWith(
        expect.objectContaining({
          responseId: "response-recovered",
          data: { q2: "block-2-answer" },
        })
      );
    });

    expect(apiClientMocks.createResponse).not.toHaveBeenCalled();
    expect(apiClientMocks.createDisplay).not.toHaveBeenCalled();
    expect(offlineStorageMocks.patchSurveyProgressSnapshot).toHaveBeenCalledWith(baseSurvey.id, {
      responseId: "response-recovered",
    });
  });

  test("bootstraps create from restored progress when display lookup returns no response", async () => {
    offlineStorageMocks.getSurveyProgress.mockResolvedValue(makeProgress());

    renderSurvey();

    fireEvent.click(await screen.findByTestId("submit-block-2"));

    await waitFor(() => {
      expect(apiClientMocks.createResponse).toHaveBeenCalledWith(
        expect.objectContaining({
          displayId: "display1234567890123456789",
          finished: true,
          data: { q1: "saved-answer", q2: "block-2-answer" },
          ttc: { q1: 111, q2: 123 },
          variables: { savedVar: "saved" },
        })
      );
    });

    expect(apiClientMocks.updateResponse).not.toHaveBeenCalled();
    expect(apiClientMocks.createDisplay).not.toHaveBeenCalled();
    expect(offlineStorageMocks.patchSurveyProgressSnapshot).toHaveBeenCalledWith(baseSurvey.id, {
      responseId: "response-created",
    });
  });

  test("creates a new display and bootstraps from restored progress when no ids are saved", async () => {
    offlineStorageMocks.getSurveyProgress.mockResolvedValue(
      makeProgress({
        surveyStateSnapshot: {
          responseId: null,
          displayId: null,
          surveyId: baseSurvey.id,
          singleUseId: null,
          userId: null,
          contactId: null,
          responseAcc: {
            finished: false,
            data: { q1: "saved-answer" },
            ttc: { q1: 111 },
            variables: { savedVar: "saved" },
          },
        },
      })
    );

    renderSurvey();

    await waitFor(() => {
      expect(apiClientMocks.createDisplay).toHaveBeenCalled();
    });

    fireEvent.click(await screen.findByTestId("submit-block-2"));

    await waitFor(() => {
      expect(apiClientMocks.createResponse).toHaveBeenCalledWith(
        expect.objectContaining({
          displayId: "display-created",
          data: { q1: "saved-answer", q2: "block-2-answer" },
        })
      );
    });

    expect(offlineStorageMocks.patchSurveyProgressSnapshot).toHaveBeenCalledWith(baseSurvey.id, {
      displayId: "display-created",
    });
  });

  test("sends the first ending id when the survey falls off the last block without a jump target", async () => {
    offlineStorageMocks.getSurveyProgress.mockResolvedValue(makeProgress());

    renderSurvey();

    fireEvent.click(await screen.findByTestId("submit-block-2"));

    await waitFor(() => {
      expect(apiClientMocks.createResponse).toHaveBeenCalledWith(
        expect.objectContaining({
          finished: true,
          endingId: "ending-1",
        })
      );
    });
  });

  test("skips responseId recovery while pending offline entries exist", async () => {
    offlineStorageMocks.getSurveyProgress.mockResolvedValue(makeProgress());
    offlineStorageMocks.countPendingResponses.mockResolvedValue(2);

    renderSurvey();

    await waitFor(() => {
      expect(offlineStorageMocks.countPendingResponses).toHaveBeenCalled();
    });

    expect(apiClientMocks.getResponseIdByDisplayId).not.toHaveBeenCalled();
  });

  test("a submit reaching the handler from the ending card is a no-op instead of throwing", async () => {
    offlineStorageMocks.getSurveyProgress.mockResolvedValue(makeProgress());

    renderSurvey();

    // Finish the survey, which moves the pointer onto the ending card.
    fireEvent.click(await screen.findByTestId("submit-block-2"));

    await waitFor(() => {
      expect(apiClientMocks.createResponse).toHaveBeenCalled();
    });

    expect(await screen.findByTestId("ending-card")).toBeTruthy();

    // Synthetic: the mock keeps the previous card clickable, so this calls `onSubmit` with the
    // pointer on the ending. It used to throw "Block not found" (ENG-2818); re-sending instead
    // would repeat `finished: true`, which the server rejects and which swaps the ending for the
    // error card. The response is already finished, so nothing is sent.
    fireEvent.click(await screen.findByTestId("submit-block-2"));

    await waitFor(() => {
      expect(screen.queryByTestId("ending-card")).toBeTruthy();
    });
    expect(apiClientMocks.updateResponse).not.toHaveBeenCalled();
  });

  test("back from the first block with no history is a no-op instead of throwing", async () => {
    offlineStorageMocks.getSurveyProgress.mockResolvedValue(
      makeProgress({ blockId: "block-1", history: [] })
    );

    renderSurvey();

    fireEvent.click(await screen.findByTestId("back-block-1"));

    // Still on the first block, and nothing was submitted — the previous behaviour threw
    // "Block not found" while reading blocks[-1] (ENG-2818).
    expect(await screen.findByTestId("submit-block-1")).toBeTruthy();
    expect(apiClientMocks.createResponse).not.toHaveBeenCalled();
    expect(apiClientMocks.updateResponse).not.toHaveBeenCalled();
  });

  test("clears stale finished progress instead of restoring the ending card", async () => {
    offlineStorageMocks.getSurveyProgress.mockResolvedValue(
      makeProgress({
        blockId: "ending-1",
        surveyStateSnapshot: {
          responseId: "response-finished",
          displayId: "display1234567890123456789",
          surveyId: baseSurvey.id,
          singleUseId: null,
          userId: null,
          contactId: null,
          responseAcc: {
            finished: true,
            data: { q1: "saved-answer", q2: "done" },
            ttc: { q1: 111, q2: 123 },
            variables: { savedVar: "saved" },
          },
        },
      })
    );

    renderSurvey();

    await waitFor(() => {
      expect(offlineStorageMocks.clearSurveyProgress).toHaveBeenCalledWith(
        baseSurvey.id,
        expect.any(Function)
      );
    });

    const [, shouldClear] = offlineStorageMocks.clearSurveyProgress.mock.calls[0];
    expect(shouldClear(makeProgress())).toBe(false);
    expect(shouldClear(makeProgress({ blockId: "ending-1" }))).toBe(true);
    expect(apiClientMocks.getResponseIdByDisplayId).not.toHaveBeenCalled();
  });
});

/**
 * The client wiring of the Flow tab's runtime (ENG-6932, ENG-6933): what `Survey` does with a rule
 * before the first question and a Mark as low quality rule, checked through the requests it sends.
 */
describe("Survey flow wiring", () => {
  const renderFlowSurvey = (
    survey: TJsWorkspaceStateSurvey,
    props: { isSpamProtectionEnabled?: boolean; getRecaptchaToken?: () => Promise<string | null> } = {}
  ) =>
    render(
      <Survey
        appUrl="http://localhost:3000"
        workspaceId="ws1234567890123456789012"
        survey={survey}
        styling={{} as any}
        isBrandingEnabled={false}
        languageCode="en"
        offlineSupport
        isSpamProtectionEnabled={props.isSpamProtectionEnabled ?? false}
        getRecaptchaToken={props.getRecaptchaToken}
      />
    );

  beforeEach(() => {
    resetSurveyMocks();
    offlineStorageMocks.getSurveyProgress.mockResolvedValue(null);
  });

  afterEach(() => {
    cleanup();
  });

  describe("Mark as low quality is sent once per response", () => {
    const sentMarkLowQuality = () =>
      [...apiClientMocks.createResponse.mock.calls, ...apiClientMocks.updateResponse.mock.calls].some(
        ([request]) => request?.markLowQuality === true
      );

    test("a session that already sent it, resumed from offline progress, does not send it again", async () => {
      offlineStorageMocks.getSurveyProgress.mockResolvedValue(makeProgress({ lowQualitySent: true }));

      renderFlowSurvey(markingSurvey);
      fireEvent.click(await screen.findByTestId("submit-block-2"));

      await waitFor(() => {
        expect(apiClientMocks.createResponse).toHaveBeenCalled();
      });
      expect(sentMarkLowQuality()).toBe(false);
    });

    test("a resumed session that never sent it sends it with the next write", async () => {
      offlineStorageMocks.getSurveyProgress.mockResolvedValue(makeProgress());

      renderFlowSurvey(markingSurvey);
      fireEvent.click(await screen.findByTestId("submit-block-2"));

      await waitFor(() => {
        expect(sentMarkLowQuality()).toBe(true);
      });
    });
  });

  test("a screen-out before the first question creates the finished response with a reCAPTCHA token", async () => {
    const getRecaptchaToken = vi.fn(async () => "recaptcha-token");

    renderFlowSurvey(
      flowSurvey({ startLogic: [startRule("ending-1")], recaptcha: { enabled: true, threshold: 0.5 } }),
      { isSpamProtectionEnabled: true, getRecaptchaToken }
    );

    await waitFor(() => {
      expect(apiClientMocks.createResponse).toHaveBeenCalledWith(
        expect.objectContaining({ finished: true, endingId: "ending-1", recaptchaToken: "recaptcha-token" })
      );
    });
    expect(getRecaptchaToken).toHaveBeenCalledTimes(1);
  });

  test("a pre-selection in a block show-if hides on open never reaches the rules after it", async () => {
    // A start rule pre-selects q1, but block-1 is hidden (`src` is not set), so the survey opens on
    // block-2, whose rule would jump to ending-2 if q1 held the pre-selected answer.
    const hiddenUnlessSrc = {
      id: "showifgroup0000000000001",
      connector: "and",
      conditions: [
        {
          id: "showifcond00000000000001",
          leftOperand: { type: "hiddenField", value: "src" },
          operator: "isSet",
        },
      ],
    };
    renderFlowSurvey(
      flowSurvey({
        startLogic: [
          {
            id: "startrule000000000000001",
            conditions: { id: "startgroup00000000000001", connector: "and", conditions: [] },
            actions: [
              {
                id: "startaction0000000000001",
                objective: "preselectAnswer",
                target: "q1",
                value: { type: "static", value: "pre" },
              },
            ],
          },
        ],
        blocks: [
          {
            ...baseSurvey.blocks[0],
            elements: [{ ...baseSurvey.blocks[0].elements[0], showIf: hiddenUnlessSrc }],
          },
          {
            ...baseSurvey.blocks[1],
            logic: [
              {
                id: "preselrule00000000000001",
                conditions: {
                  id: "preselgroup0000000000001",
                  connector: "and",
                  conditions: [
                    {
                      id: "preselcond00000000000001",
                      operator: "equals",
                      leftOperand: { type: "element", value: "q1" },
                      rightOperand: { type: "static", value: "pre" },
                    },
                  ],
                },
                actions: [{ id: "preselaction000000000001", objective: "jumpToBlock", target: "ending-2" }],
              },
            ],
          },
        ],
        endings: [{ id: "ending-1" }, { id: "ending-2" }],
      })
    );

    fireEvent.click(await screen.findByTestId("submit-block-2"));

    await waitFor(() => {
      expect(apiClientMocks.createResponse).toHaveBeenCalledWith(
        expect.objectContaining({ finished: true, endingId: "ending-1" })
      );
    });
    const [request] = apiClientMocks.createResponse.mock.calls[0];
    expect(request.data).not.toHaveProperty("q1");
  });

  test("the block a start rule jumped to shows no Back: the respondent saw no page before it", async () => {
    renderFlowSurvey(flowSurvey({ startLogic: [startRule("block-2")] }));

    const back = await screen.findByTestId("back-block-2");

    await waitFor(() => {
      expect(back.getAttribute("data-first-block")).toBe("true");
    });
  });
});

describe("Survey card logo (brand kit logo placement on the card)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    offlineStorageMocks.countPendingResponses.mockResolvedValue(0);
    offlineStorageMocks.getPendingResponses.mockResolvedValue([]);
    offlineStorageMocks.getSurveyProgress.mockResolvedValue(null);
    apiClientMocks.createDisplay.mockResolvedValue({ ok: true, data: { id: "display-created" } });
    window.parent.postMessage = vi.fn();
  });

  afterEach(() => {
    cleanup();
  });

  const renderWithCardLogo = (
    cardLogo: { url: string; bgColor?: string; alt: string } | undefined,
    styling: Record<string, unknown> = {}
  ) =>
    render(
      <Survey
        appUrl="http://localhost:3000"
        workspaceId="ws1234567890123456789012"
        survey={baseSurvey}
        styling={styling as any}
        isBrandingEnabled={false}
        languageCode="en"
        isSpamProtectionEnabled={false}
        cardLogo={cardLogo}
      />
    );

  test("shows the logo at the top of the current card", async () => {
    renderWithCardLogo({ url: "https://cdn.example.com/logo.png", bgColor: "#ff0000", alt: "Company logo" });

    await screen.findByTestId("submit-block-1");
    const logos = screen.getAllByRole("img", { name: "Company logo" });
    expect(logos).toHaveLength(1);
    expect(logos[0].getAttribute("src")).toBe("https://cdn.example.com/logo.png");
  });

  test("shows no logo on the card without one", async () => {
    renderWithCardLogo(undefined);

    await screen.findByTestId("submit-block-1");
    expect(screen.queryByRole("img")).toBeNull();
  });

  test("shows no logo on the card of a cardless survey, which has no card", async () => {
    renderWithCardLogo(
      { url: "https://cdn.example.com/logo.png", alt: "Company logo" },
      { cardArrangement: { linkSurveys: "cardless", appSurveys: "straight" } }
    );

    await screen.findByTestId("submit-block-1");
    expect(screen.queryByRole("img", { name: "Company logo" })).toBeNull();
  });
});

describe("Survey display source", () => {
  beforeEach(() => {
    resetSurveyMocks();
    offlineStorageMocks.getSurveyProgress.mockResolvedValue(null);
    window.history.replaceState({}, "", "/s/survey?source=linkedin");
  });

  afterEach(() => {
    cleanup();
    window.history.replaceState({}, "", "/");
  });

  const renderLinkSurvey = (distributionId?: string) =>
    render(
      <Survey
        appUrl="http://localhost:3000"
        workspaceId="ws1234567890123456789012"
        survey={baseSurvey}
        styling={{} as any}
        isBrandingEnabled={false}
        languageCode="en"
        isSpamProtectionEnabled={false}
        distributionId={distributionId}
      />
    );

  test("sends the link's source with the display of a distribution's link", async () => {
    renderLinkSurvey("distribution123456789012");

    await waitFor(() => {
      expect(apiClientMocks.createDisplay).toHaveBeenCalledWith(
        expect.objectContaining({ distributionId: "distribution123456789012", source: "linkedin" })
      );
    });
  });

  test("sends no source without a distribution, as on a host page of an app survey", async () => {
    renderLinkSurvey();

    await waitFor(() => {
      expect(apiClientMocks.createDisplay).toHaveBeenCalled();
    });
    expect(apiClientMocks.createDisplay.mock.calls[0][0]).not.toHaveProperty("source");
  });
});
