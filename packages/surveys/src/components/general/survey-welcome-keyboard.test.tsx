import { cleanup, fireEvent, waitFor } from "@testing-library/preact";
import { type Mock, afterEach, describe, expect, test, vi } from "vitest";
import type { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { buildSurvey, i18n, navButton, renderSurvey, screen } from "./__fixtures__/rendered-survey";

/**
 * Keyboard activation of the welcome card's button (ENG-7818), on the real survey tree in the editor
 * preview and in the survey a respondent sees. With no `appUrl`, the live cases hand their response to
 * `onResponse` instead of the API, which is how these tests count it.
 *
 * happy-dom does not turn a keydown on a focused <button> into a click the way a browser does, so a
 * keydown here reaches only the survey's own Enter handling: these tests fail if that handling is
 * missing. Space and pointer activation reach the card as a click, which `fireEvent.click` stands in
 * for. Real-browser activation and focus are covered by the before/after run in the PR.
 */

afterEach(() => {
  cleanup();
});

const WELCOME = "Welcome to the survey";
const FIRST = "What brought you here?";

const textQuestion = (id: string, headline: string) => ({
  id,
  type: "openText",
  headline: i18n(headline),
  required: false,
  inputType: "text",
  charLimit: { enabled: false },
});

const surveyOfType = (type: "link" | "app") =>
  buildSurvey({
    type,
    welcomeCard: {
      enabled: true,
      headline: i18n(WELCOME),
      buttonLabel: i18n("Start"),
      timeToFinish: false,
      showResponseCount: false,
    },
    elements: [textQuestion("first", FIRST), textQuestion("second", "Anything else?")],
  });

const live = { isPreviewMode: false };

const cases = [
  { name: "link survey in the editor preview", type: "link", props: { isPreviewMode: true } },
  { name: "app survey in the editor preview", type: "app", props: { isPreviewMode: true } },
  { name: "link survey a respondent opens", type: "link", props: live },
  { name: "app survey a respondent sees", type: "app", props: live },
] as const;

/** Renders the survey and focuses its welcome button, as Tab would. */
const focusStart = async (type: "link" | "app", props: (typeof cases)[number]["props"]) => {
  const onResponse = vi.fn<NonNullable<SurveyContainerProps["onResponse"]>>();
  renderSurvey(surveyOfType(type), { ...props, onResponse });
  await screen.findAllByText(WELCOME);
  const start = navButton("Start");
  start.focus();
  return { start, onResponse };
};

/**
 * The survey moved past the welcome card to its first question, and no further: the first of two
 * questions shows Next, where the last would show Finish.
 */
const expectStartedOnce = async (onResponse: Mock<NonNullable<SurveyContainerProps["onResponse"]>>) => {
  await waitFor(() => expect(navButton("common.next")).toBeTruthy());
  expect(screen.getAllByText(FIRST).length).toBeGreaterThan(0);
  expect(onResponse).toHaveBeenCalledTimes(1);
  expect(onResponse.mock.calls[0][0]).toMatchObject({ data: { welcomeCard: "clicked" } });
};

describe.each(cases)("welcome button, $name", ({ type, props }) => {
  test("Enter on the focused button starts the survey", async () => {
    const { start, onResponse } = await focusStart(type, props);

    fireEvent.keyDown(start, { key: "Enter" });

    await expectStartedOnce(onResponse);
  });

  test("Space or a pointer click still starts the survey", async () => {
    const { start, onResponse } = await focusStart(type, props);

    fireEvent.click(start);

    await expectStartedOnce(onResponse);
  });

  test("a held Enter's repeats do not start the survey on their own", async () => {
    const { start, onResponse } = await focusStart(type, props);

    fireEvent.keyDown(start, { key: "Enter", repeat: true });

    expect(onResponse).not.toHaveBeenCalled();
    expect(screen.getAllByText(WELCOME).length).toBeGreaterThan(0);
  });

  test("Cmd+Enter starts the survey through the submit shortcut", async () => {
    const { start, onResponse } = await focusStart(type, props);

    fireEvent.keyDown(start, { key: "Enter", metaKey: true });

    await expectStartedOnce(onResponse);
  });
});
