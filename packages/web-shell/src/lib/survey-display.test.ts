import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { TSurveyProps } from "@formbricks/sdk-core/web";
import { loadRenderer } from "@/lib/renderer";
import { createSurveyDisplay } from "./survey-display";

vi.mock("@/lib/recaptcha", () => ({ executeRecaptcha: vi.fn(), loadRecaptchaScript: vi.fn() }));
vi.mock("@/lib/renderer", () => ({
  loadRenderer: vi.fn(),
  removeSurveyFromPage: vi.fn(() => document.getElementById("survey")?.remove()),
  setRendererAppearance: vi.fn(),
}));

/** A renderer that draws a focusable survey and takes the focus when asked, as the real one does. */
const renderSurvey = vi.fn((props: { autoFocus?: boolean; onClose: () => void }) => {
  const survey = document.createElement("div");
  survey.id = "survey";
  survey.innerHTML = "<button>Yes</button>";
  document.body.append(survey);
  if (props.autoFocus) survey.querySelector("button")?.focus();
});
const closeSurvey = () => renderSurvey.mock.calls[0][0].onClose();

const props = (autoFocus?: boolean) =>
  ({ appUrl: "https://app.test", appearance: "light", autoFocus }) as unknown as TSurveyProps;

/** A creative's button in an open shadow root, focused as a press leaves it. */
const pressCreative = (): { host: HTMLElement; button: HTMLButtonElement } => {
  const host = document.createElement("div");
  const button = document.createElement("button");
  host.attachShadow({ mode: "open" }).append(button);
  document.body.append(host);
  button.focus();
  return { host, button };
};

const deepActive = () => document.activeElement?.shadowRoot?.activeElement ?? document.activeElement;

beforeEach(() => {
  vi.mocked(loadRenderer).mockResolvedValue({ renderSurvey } as never);
});

afterEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = "";
});

describe("createSurveyDisplay: the focus after a survey a press opened", () => {
  test("goes back to the pressed creative when the survey closes", async () => {
    const { button } = pressCreative();
    await createSurveyDisplay(vi.fn()).show("show-1", props(true));
    expect(document.activeElement?.textContent).toBe("Yes");

    closeSurvey();

    expect(deepActive()).toBe(button);
  });

  test("goes back to the pressed creative when SDK Core takes the survey off (logout) too", async () => {
    const { button } = pressCreative();
    const display = createSurveyDisplay(vi.fn());
    await display.show("show-1", props(true));

    display.close("show-1");

    expect(document.getElementById("survey")).toBeNull();
    expect(deepActive()).toBe(button);
  });

  test("stays on the body when the pressed creative is gone (a Banner dismissed by the press)", async () => {
    const { host } = pressCreative();
    await createSurveyDisplay(vi.fn()).show("show-1", props(true));
    host.remove();

    closeSurvey();

    expect(document.activeElement).toBe(document.body);
  });

  test("is left where the visitor put it, and a survey that opened by itself moves nothing", async () => {
    pressCreative();
    await createSurveyDisplay(vi.fn()).show("show-1", props(true));
    const elsewhere = document.createElement("input");
    document.body.append(elsewhere);
    elsewhere.focus();
    closeSurvey();
    expect(document.activeElement).toBe(elsewhere);

    document.body.innerHTML = "";
    renderSurvey.mockClear();
    pressCreative();
    await createSurveyDisplay(vi.fn()).show("show-2", props());
    (deepActive() as HTMLElement).blur();
    closeSurvey();
    expect(document.activeElement).toBe(document.body);
  });
});

describe("createSurveyDisplay: a survey that continues a response", () => {
  test("says so once it is drawn, since no display will", async () => {
    const answer = vi.fn();
    const continuedResponse = { id: "response-1" };
    await createSurveyDisplay(answer).show("show-1", { ...props(), continuedResponse });
    expect(answer.mock.calls).toEqual([[{ type: "survey.continued", id: "show-1" }]]);

    answer.mockClear();
    await createSurveyDisplay(answer).show("show-2", props());
    expect(answer).not.toHaveBeenCalled();
  });
});
