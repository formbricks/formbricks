import { apiClientMocks, offlineStorageMocks, resetSurveyMocks } from "./__mocks__/survey-setup";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { SurveyState } from "@/lib/survey-state";
import { baseSurvey, flowSurvey, makeProgress, markingSurvey, startRule } from "./__fixtures__/survey-flow";
import { Survey } from "./survey";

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
    expect(offlineStorageMocks.patchSurveyProgressSnapshot).toHaveBeenCalledWith(
      baseSurvey.id,
      expect.any(SurveyState),
      {
        responseId: "response-recovered",
      }
    );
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
    expect(offlineStorageMocks.patchSurveyProgressSnapshot).toHaveBeenCalledWith(
      baseSurvey.id,
      expect.any(SurveyState),
      {
        responseId: "response-created",
      }
    );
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

    expect(offlineStorageMocks.patchSurveyProgressSnapshot).toHaveBeenCalledWith(
      baseSurvey.id,
      expect.any(SurveyState),
      {
        displayId: "display-created",
      }
    );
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

// ADR 0121: a Display is one respondent seeing the survey, and continuing is the same respondent.
describe("Survey continuing an unfinished response", () => {
  beforeEach(() => {
    resetSurveyMocks();
    offlineStorageMocks.getSurveyProgress.mockResolvedValue(null);
    apiClientMocks.createDisplay.mockResolvedValue({ ok: true, data: { id: "display-created" } });
  });

  afterEach(cleanup);

  test("creates no display, and saves to the response it continues", async () => {
    const onDisplayCreated = vi.fn();
    apiClientMocks.updateResponse.mockResolvedValue({ ok: true, data: { quotaFull: false } });
    render(
      <Survey
        appUrl="http://localhost:3000"
        workspaceId="ws1234567890123456789012"
        survey={baseSurvey}
        styling={{} as any}
        isBrandingEnabled={false}
        languageCode="en"
        isSpamProtectionEnabled={false}
        distributionId="distribution123456789012"
        continuedResponse={{ id: "resp-continued", data: {}, ttc: {}, language: null }}
        onDisplayCreated={onDisplayCreated}
      />
    );

    fireEvent.click(await screen.findByTestId("submit-block-1"));

    await waitFor(() => {
      expect(apiClientMocks.updateResponse).toHaveBeenCalledWith(
        expect.objectContaining({ responseId: "resp-continued" })
      );
    });
    expect(apiClientMocks.createDisplay).not.toHaveBeenCalled();
    expect(onDisplayCreated).not.toHaveBeenCalled();
    expect(apiClientMocks.createResponse).not.toHaveBeenCalled();
  });

  const renderContinued = (props: Partial<Parameters<typeof Survey>[0]>) =>
    render(
      <Survey
        appUrl="http://localhost:3000"
        workspaceId="ws1234567890123456789012"
        survey={baseSurvey}
        styling={{} as any}
        isBrandingEnabled={false}
        languageCode="en"
        isSpamProtectionEnabled={false}
        prefillResponseData={{ q1: "2" }}
        skipPrefilled
        continuedResponse={{ id: "resp-continued", data: { q1: "4" }, ttc: { q1: 0 }, language: null }}
        {...props}
      />
    );

  test("a new click in the same email saves its answer at once, and only that save names it (ADR 0119)", async () => {
    renderContinued({ linkAnswers: "q1=2", applyLinkAnswers: true });

    await waitFor(() => {
      expect(apiClientMocks.updateResponse).toHaveBeenCalledWith(
        expect.objectContaining({
          responseId: "resp-continued",
          data: { q1: "2" },
          finished: false,
          linkAnswers: "q1=2",
        })
      );
    });

    fireEvent.click(await screen.findByTestId("submit-block-2"));
    await waitFor(() => {
      expect(apiClientMocks.updateResponse).toHaveBeenCalledTimes(2);
    });
    expect(apiClientMocks.updateResponse.mock.calls[1][0].linkAnswers).toBeUndefined();
  });

  test("without a new click the earlier answer stays, and nothing is saved", async () => {
    renderContinued({ linkAnswers: "q1=2" });

    await screen.findByTestId("submit-block-2");
    expect(apiClientMocks.updateResponse).not.toHaveBeenCalled();
  });

  test("a first click's create names the link's answers", async () => {
    renderContinued({ linkAnswers: "q1=2", continuedResponse: undefined });

    fireEvent.click(await screen.findByTestId("submit-block-1"));

    await waitFor(() => {
      expect(apiClientMocks.createResponse).toHaveBeenCalledWith(
        expect.objectContaining({ linkAnswers: "q1=2" })
      );
    });
  });
});
