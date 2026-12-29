import { act, cleanup, fireEvent, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { ApiClient } from "@/lib/api-client";
import {
  ENDING_HEADLINE,
  buildSurvey,
  i18n,
  navButton,
  renderSurvey,
  screen,
} from "./__fixtures__/rendered-survey";

// The t mock returns the key, so the buttons are found by their accessible name's key.
const RESTART = { name: "common.restart_survey" };
const CONFIRM = { name: /^common\.confirm\. / };
const NOTE = "common.progress_saved";
const WELCOME = "Tell us about your delivery";

const openText = (id: string, headline: string) => ({
  id,
  type: "openText",
  headline: i18n(headline),
  inputType: "text",
  required: false,
});
const elements = [openText("q1", "What did you order?"), openText("q2", "How was it?")];
const survey = buildSurvey({ elements });
const welcomeSurvey = buildSurvey({
  elements,
  welcomeCard: { enabled: true, headline: i18n(WELCOME), timeToFinish: false, showResponseCount: false },
});

const createDisplay = vi.spyOn(ApiClient.prototype, "createDisplay");
const createResponse = vi.spyOn(ApiClient.prototype, "createResponse");
const updateResponse = vi.spyOn(ApiClient.prototype, "updateResponse");

const open = (props: Partial<SurveyContainerProps> = {}) => {
  const onRestart = vi.fn<NonNullable<SurveyContainerProps["onRestart"]>>(() => Promise.resolve({}));
  renderSurvey(props.survey ?? survey, {
    appUrl: "http://localhost:3000",
    workspaceId: "ws1234567890123456789012",
    isPreviewMode: false,
    isProgressSaved: true,
    onRestart,
    ...props,
  });
  return onRestart;
};

// Only the last page's button says Finish, so the button names the page that is open.
const firstPage = () => waitFor(() => navButton("common.next"));
const secondPage = () => waitFor(() => navButton("common.finish"));

const answerFirstPage = async () => {
  const next = await firstPage();
  fireEvent.input(screen.getByRole("textbox", { name: "What did you order?" }), {
    target: { value: "A bicycle" },
  });
  fireEvent.click(next);
  await secondPage();
};

const restart = async () => {
  fireEvent.click(await screen.findByRole("button", RESTART));
  fireEvent.click(screen.getByRole("button", CONFIRM));
};

beforeEach(() => {
  vi.clearAllMocks();
  createDisplay.mockResolvedValue({ ok: true, data: { id: "display-1" } });
  createResponse.mockResolvedValue({ ok: true, data: { id: "resp-1", quotaFull: false } });
  updateResponse.mockResolvedValue({ ok: true, data: { quotaFull: false } });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("where the line shows", () => {
  test("from the second page on, also without branding, and not on the ending", async () => {
    open();
    await firstPage();
    expect(screen.queryByText(NOTE)).toBeNull();

    await answerFirstPage();
    // The card before the current one is mounted too: the line is there once.
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    expect(screen.getByRole("button", RESTART).textContent).toBe("common.restart");

    fireEvent.click(await secondPage());
    await screen.findByText(ENDING_HEADLINE);
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  test.each([
    ["the host doesn't know yet that the progress is saved", { isProgressSaved: false }],
    ["the host can't restart", { onRestart: undefined }],
    ["the survey is a preview", { isPreviewMode: true }],
  ])("not when %s", async (_reason, props) => {
    open(props);
    await answerFirstPage();
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  test("the note is no live region, so it isn't read out on every page", async () => {
    open();
    await answerFirstPage();
    const line = screen.getByText(NOTE).parentElement;
    expect(line?.closest("[aria-live]")?.getAttribute("aria-live") ?? "off").toBe("off");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the second click", () => {
  test.each([
    ["a link or website keeps", {}, "common.restart_keeps_answers"],
    ["an invite deletes", { inviteToken: "invite-token" }, "common.restart_deletes_answers"],
  ])(
    "before it, the line says that %s the answers, and so does the button's name",
    async (_, props, effect) => {
      open(props);
      await answerFirstPage();
      expect(screen.queryByText(effect)).toBeNull();

      fireEvent.click(await screen.findByRole("button", RESTART));

      expect(screen.getByText(effect)).toBeTruthy();
      expect(screen.getByRole("button", { name: `common.confirm. ${effect}` })).toBeTruthy();
    }
  );

  test("Restart turns into Confirm and back after 5 seconds, without restarting", async () => {
    const onRestart = open();
    await answerFirstPage();
    vi.useFakeTimers();

    fireEvent.click(screen.getByRole("button", RESTART));
    expect(screen.getByRole("button", CONFIRM).textContent).toBe("common.confirm");
    await act(() => void vi.advanceTimersByTime(4900));
    expect(screen.getByRole("button", CONFIRM)).toBeTruthy();
    await act(() => void vi.advanceTimersByTime(200));

    expect(screen.getByRole("button", RESTART)).toBeTruthy();
    expect(onRestart).not.toHaveBeenCalled();
  });

  test("Confirm turns back when the focus leaves it", async () => {
    const onRestart = open();
    await answerFirstPage();

    fireEvent.click(screen.getByRole("button", RESTART));
    const confirm = screen.getByRole("button", CONFIRM);
    // Safari doesn't focus a clicked button, and without focus there is nothing to leave.
    expect(document.activeElement).toBe(confirm);
    await act(() => confirm.blur());

    expect(screen.getByRole("button", RESTART)).toBeTruthy();
    expect(onRestart).not.toHaveBeenCalled();
  });

  test("a second press that lands on the sentence instead leaves Confirm in place", async () => {
    open();
    await answerFirstPage();

    fireEvent.click(await screen.findByRole("button", RESTART));

    // False when the press was prevented, so the browser leaves the focus on Confirm.
    expect(fireEvent.mouseDown(screen.getByText("common.restart_keeps_answers"))).toBe(false);
  });

  test("Confirm restarts in Safari, where a press takes the focus off a button", async () => {
    const onRestart = open();
    await answerFirstPage();

    fireEvent.click(screen.getByRole("button", RESTART));
    const confirm = screen.getByRole("button", CONFIRM);
    await act(() => {
      if (fireEvent.mouseDown(confirm)) confirm.blur();
    });
    fireEvent.click(confirm);

    await waitFor(() => expect(onRestart).toHaveBeenCalled());
  });
});

describe("restarting", () => {
  test("a link starts over, and its next answer creates a new response on a new display", async () => {
    open();
    await answerFirstPage();
    await waitFor(() => expect(createResponse).toHaveBeenCalledTimes(1));
    createDisplay.mockResolvedValue({ ok: true, data: { id: "display-2" } });

    await restart();

    await firstPage();
    expect(screen.queryByText(NOTE)).toBeNull();
    await waitFor(() => expect(createDisplay).toHaveBeenCalledTimes(2));
    await answerFirstPage();
    await waitFor(() => expect(createResponse).toHaveBeenCalledTimes(2));
    expect(createResponse.mock.calls[1][0]).toMatchObject({
      displayId: "display-2",
      data: { q1: "A bicycle" },
    });
    expect(updateResponse).not.toHaveBeenCalled();
  });

  test("a link that fills in and starts elsewhere applies neither, but its answers count as seen", async () => {
    open({
      prefillResponseData: { q1: "4" },
      skipPrefilled: true,
      startAtQuestionId: "q1",
      linkAnswers: "q1=4",
    });
    await secondPage();
    await waitFor(() => expect(createResponse).toHaveBeenCalledTimes(1));

    await restart();

    await firstPage();
    const box = screen.getByRole<HTMLInputElement>("textbox", { name: "What did you order?" });
    expect(box.value).toBe("");
    // Time for a page that skips itself to do so.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(createResponse).toHaveBeenCalledTimes(1);

    await answerFirstPage();
    await waitFor(() => expect(createResponse).toHaveBeenCalledTimes(2));
    expect(createResponse.mock.calls[1][0]).toMatchObject({ data: { q1: "A bicycle" }, linkAnswers: "q1=4" });
    fireEvent.click(await secondPage());
    await waitFor(() => expect(updateResponse).toHaveBeenCalledTimes(1));
    expect(updateResponse.mock.calls[0][0].linkAnswers).toBeUndefined();
  });

  test("a link that starts at a later question starts over on the first page", async () => {
    open({
      startAtQuestionId: "q2",
      continuedResponse: { id: "resp-1", data: { q1: "earlier" }, ttc: { q1: 5 }, language: null },
    });
    await secondPage();
    await restart();
    expect(await firstPage()).toBeTruthy();
  });

  test("an invite starts over on the same response, welcome card included, without a new display", async () => {
    const emptied = { id: "resp-invite", data: {}, ttc: {}, language: null };
    open({
      survey: welcomeSurvey,
      continuedResponse: { ...emptied, data: { q1: "earlier" }, ttc: { q1: 5 } },
      onRestart: () => Promise.resolve({ continuedResponse: emptied }),
    });
    await secondPage();

    await restart();

    await screen.findByText(WELCOME);
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(createDisplay).not.toHaveBeenCalled();
  });

  test("an invite emptied earlier opens like a fresh survey after a reload", async () => {
    open({
      survey: welcomeSurvey,
      continuedResponse: { id: "resp-invite", data: {}, ttc: {}, language: null },
    });

    await screen.findByText(WELCOME);
    expect(createDisplay).not.toHaveBeenCalled();
  });

  test("answers after an invite's Restart are saved to its one response", async () => {
    const emptied = { id: "resp-invite", data: {}, ttc: {}, language: null };
    open({
      continuedResponse: { ...emptied, data: { q1: "earlier" }, ttc: { q1: 5 } },
      onRestart: () => Promise.resolve({ continuedResponse: emptied }),
    });
    await secondPage();
    await restart();
    await firstPage();

    await answerFirstPage();

    await waitFor(() => expect(updateResponse).toHaveBeenCalledTimes(1));
    expect(updateResponse.mock.calls[0][0]).toMatchObject({
      responseId: "resp-invite",
      data: { q1: "A bicycle" },
    });
    expect(createResponse).not.toHaveBeenCalled();
  });

  test("a page still being saved is saved before the host restarts, and nothing after", async () => {
    type TSaved = Awaited<ReturnType<ApiClient["createResponse"]>>;
    let finishSave = (_: TSaved) => {};
    createResponse.mockReturnValue(new Promise<TSaved>((resolve) => (finishSave = resolve)));
    const onRestart = open();
    await answerFirstPage();

    await restart();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(onRestart).not.toHaveBeenCalled();
    expect(navButton("common.finish").closest("[inert]")).not.toBeNull();

    finishSave({ ok: true, data: { id: "resp-1", quotaFull: false } });
    await waitFor(() => expect(onRestart).toHaveBeenCalledTimes(1));
  });

  test("when it fails the survey stays as it was, says so, and lets the respondent try again", async () => {
    const onRestart = vi
      .fn<NonNullable<SurveyContainerProps["onRestart"]>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({});
    open({ onRestart });
    await answerFirstPage();

    await restart();

    expect((await screen.findByRole("alert")).textContent).toBe("common.restart_failed");
    expect(navButton("common.finish").closest("[inert]")).toBeNull();
    expect(createDisplay).toHaveBeenCalledTimes(1);

    await restart();
    await firstPage();
    expect(onRestart).toHaveBeenCalledTimes(2);
  });
});

describe("while an answer is still being sent", () => {
  const thirdPageSurvey = buildSurvey({ elements: [...elements, openText("q3", "Anything else?")] });
  // Hidden by its class: the words keep their space, so Restart doesn't move.
  const isNoteShown = () => !screen.getByText(NOTE).classList.contains("invisible");
  const holdSave = () => {
    type TSaved = Awaited<ReturnType<ApiClient["updateResponse"]>>;
    let finish = (_: TSaved) => {};
    updateResponse.mockReturnValueOnce(new Promise<TSaved>((resolve) => (finish = resolve)));
    return () => finish({ ok: true, data: { quotaFull: false } });
  };
  const openSecondPage = async () => {
    open({ survey: thirdPageSurvey });
    fireEvent.click(await firstPage());
    await screen.findByText(NOTE);
    await waitFor(() => expect(isNoteShown()).toBe(true));
  };

  test("the note is hidden until that answer is stored, and Restart stays", async () => {
    await openSecondPage();
    const finishSave = holdSave();

    fireEvent.click(navButton("common.next"));
    await secondPage();
    expect(isNoteShown()).toBe(false);
    expect(screen.getByRole("button", RESTART)).toBeTruthy();

    finishSave();
    await waitFor(() => expect(isNoteShown()).toBe(true));
  });

  test("the note waits for the last of several answers", async () => {
    await openSecondPage();
    const finishFirst = holdSave();
    const finishSecond = holdSave();

    fireEvent.click(navButton("common.next"));
    await secondPage();
    fireEvent.click(screen.getByRole("button", { name: "common.back" }));
    fireEvent.click(await firstPage());
    await secondPage();

    finishFirst();
    await waitFor(() => expect(updateResponse).toHaveBeenCalledTimes(2));
    expect(isNoteShown()).toBe(false);

    finishSecond();
    await waitFor(() => expect(isNoteShown()).toBe(true));
  });
});

describe("a host that keeps the browser's key", () => {
  const openKeeping = (isKept: boolean, props: Partial<SurveyContainerProps> = {}) => {
    const onResponseSaved = vi.fn<NonNullable<SurveyContainerProps["onResponseSaved"]>>(() =>
      Promise.resolve(isKept)
    );
    open({ isProgressSaved: false, onResponseSaved, ...props });
    return onResponseSaved;
  };

  test("the line shows once the host kept the key, and stays away when it couldn't", async () => {
    openKeeping(true);
    await answerFirstPage();
    await screen.findByText(NOTE);
    cleanup();

    const onResponseSaved = openKeeping(false, { isProgressSaved: true });
    await answerFirstPage();
    await waitFor(() => expect(onResponseSaved).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText(NOTE)).toBeNull());
  });

  test("an answer about a save from before a Restart does not bring the line back", async () => {
    let answerFirstSave = (_: boolean) => {};
    const onResponseSaved = vi.fn<NonNullable<SurveyContainerProps["onResponseSaved"]>>(
      () => new Promise<boolean>((resolve) => (answerFirstSave = resolve))
    );
    open({ onResponseSaved });
    await answerFirstPage();
    await waitFor(() => expect(onResponseSaved).toHaveBeenCalled());
    await restart();
    await firstPage();

    await act(async () => answerFirstSave(true));
    type TCreated = Awaited<ReturnType<ApiClient["createResponse"]>>;
    let finishCreate = (_: TCreated) => {};
    createResponse.mockReturnValueOnce(new Promise<TCreated>((resolve) => (finishCreate = resolve)));
    await answerFirstPage();

    expect(screen.queryByText(NOTE)).toBeNull();
    // A save left hanging would hold back the next test's.
    finishCreate({ ok: true, data: { id: "resp-2", quotaFull: false } });
    await waitFor(() => expect(onResponseSaved).toHaveBeenCalledTimes(2));
  });

  test("after a Restart the line is back only once the next answer is saved", async () => {
    openKeeping(true);
    await answerFirstPage();
    await restart();
    await firstPage();

    createResponse.mockReturnValue(new Promise(() => {}));
    await answerFirstPage();
    expect(createResponse).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});

test("a survey that closes tells its host at once, before it has animated out", async () => {
  const onClosing = vi.fn<NonNullable<SurveyContainerProps["onClosing"]>>();
  const onClose = vi.fn<NonNullable<SurveyContainerProps["onClose"]>>();
  open({ survey: { ...survey, type: "app" }, mode: "modal", placement: "center", onClosing, onClose });
  await firstPage();

  fireEvent.click(screen.getByRole("button", { name: "common.close_survey" }));

  expect(onClosing).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
});

describe("in a mobile app, whose SDK only gave the survey a secret (ADR 0123)", () => {
  const SECRET = "s".repeat(43);
  // Its own ID: a save an earlier test never answers holds up the queue of its survey.
  const appSurvey = { ...survey, id: "survey-in-an-app" };
  const endContinueKey = vi.spyOn(ApiClient.prototype, "endContinueKey");
  const inApp = (props: Partial<SurveyContainerProps> = {}) =>
    open({
      survey: appSurvey,
      isProgressSaved: undefined,
      onRestart: undefined,
      continueSecret: SECRET,
      ...props,
    });
  const continuedResponse = { id: "resp-0", data: { q1: "A bicycle" }, ttc: { q1: 1 }, language: null };

  beforeEach(() => {
    createResponse.mockResolvedValue({
      ok: true,
      data: { id: "resp-1", quotaFull: false, continueKey: `resp-1.${SECRET}` },
    });
    endContinueKey.mockResolvedValue({ ok: true, data: {} });
  });

  test("the first save sends the secret, and the line shows once the server took it", async () => {
    inApp();
    await answerFirstPage();

    await screen.findByText(NOTE);
    expect(createResponse).toHaveBeenCalledWith(expect.objectContaining({ continueSecret: SECRET }));
  });

  test("the line stays away when the server didn't take it", async () => {
    createResponse.mockResolvedValue({ ok: true, data: { id: "resp-1", quotaFull: false } });
    inApp();
    await answerFirstPage();
    await waitFor(() => expect(createResponse).toHaveBeenCalled());
    await act(() => Promise.resolve());

    expect(screen.queryByText(NOTE)).toBeNull();
  });

  test("Restart ends the key itself, and the SDK hears about the next response", async () => {
    const onResponseCreated = vi.fn<(responseId?: string) => void>();
    inApp({ onResponseCreated });
    await answerFirstPage();
    await restart();
    await firstPage();

    expect(endContinueKey).toHaveBeenCalledExactlyOnceWith({
      surveyId: appSurvey.id,
      key: `resp-1.${SECRET}`,
    });
    createResponse.mockResolvedValue({
      ok: true,
      data: { id: "resp-2", quotaFull: false, continueKey: `resp-2.${SECRET}` },
    });
    await answerFirstPage();
    await screen.findByText(NOTE);
    expect(onResponseCreated.mock.calls).toEqual([["resp-1"], ["resp-2"]]);
  });

  test("a continued response shows the line at once, and Restart goes back to the app's hidden fields", async () => {
    inApp({
      continuedResponse,
      hiddenFieldsRecord: { plan: "pro" },
      restartHiddenFieldsRecord: { plan: "free" },
      survey: {
        ...appSurvey,
        embeddedFields: [
          {
            field: { name: "plan", source: "ingested", dataType: "string" },
            link: { storageKey: "plan" },
          },
        ],
      } as SurveyContainerProps["survey"],
    });
    await secondPage();
    expect(screen.getByText(NOTE)).toBeTruthy();
    await restart();
    await answerFirstPage();

    expect(endContinueKey).toHaveBeenCalledWith({ surveyId: appSurvey.id, key: `resp-0.${SECRET}` });
    await waitFor(() =>
      expect(createResponse).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ plan: "free" }) })
      )
    );
  });

  test("a Restart the server didn't take leaves the survey as it is", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    endContinueKey.mockRejectedValue(new Error("offline"));
    inApp();
    await answerFirstPage();
    await restart();

    expect(await screen.findByText("common.restart_failed")).toBeTruthy();
    expect(navButton("common.finish")).toBeTruthy();
  });
});
