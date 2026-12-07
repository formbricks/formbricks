import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, test, vi } from "vitest";
import { buildSurvey, i18n } from "./__fixtures__/rendered-survey";
import { WelcomeCard } from "./welcome-card";

/**
 * Keyboard activation of the welcome card's button (ENG-7818). happy-dom does not turn a keydown on a
 * focused <button> into a click the way a browser does, so these tests assert the card's own Enter
 * handling; Space and pointer activation reach the card as a click, which `fireEvent.click` stands in
 * for. A real browser's activation is covered by the before/after run in the PR.
 */

afterEach(() => {
  cleanup();
});

const renderCard = ({ type, isPreviewMode }: { type: "link" | "app"; isPreviewMode: boolean }) => {
  const onSubmit = vi.fn();
  render(
    <WelcomeCard
      headline={i18n("Welcome")}
      buttonLabel={i18n("Start")}
      onSubmit={onSubmit}
      survey={buildSurvey({ type })}
      languageCode="default"
      autoFocusEnabled={false}
      isCurrent
      responseData={{}}
      variablesData={{}}
      fullSizeCards={false}
      isPreviewMode={isPreviewMode}
    />
  );
  const button = screen.getByRole("button", { name: "Start" });
  button.focus();
  return { onSubmit, button };
};

const cases = [
  { name: "link survey in the editor preview", type: "link", isPreviewMode: true },
  { name: "app survey in the editor preview", type: "app", isPreviewMode: true },
  { name: "link survey a respondent opens", type: "link", isPreviewMode: false },
  { name: "app survey a respondent sees", type: "app", isPreviewMode: false },
] as const;

describe.each(cases)("welcome button, $name", ({ type, isPreviewMode }) => {
  test("Enter on the focused button starts the survey exactly once", () => {
    const { onSubmit, button } = renderCard({ type, isPreviewMode });

    fireEvent.keyDown(button, { key: "Enter" });

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith({ welcomeCard: "clicked" }, {});
  });

  test("Enter does not also let the browser click the button, which would start it twice", () => {
    const { button } = renderCard({ type, isPreviewMode });

    const notCancelled = fireEvent.keyDown(button, { key: "Enter" });

    expect(notCancelled).toBe(false);
  });

  test("Space or a pointer click still starts the survey once", () => {
    const { onSubmit, button } = renderCard({ type, isPreviewMode });

    fireEvent.click(button);

    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  test("Cmd+Enter starts the survey once, through the submit shortcut only", () => {
    const { onSubmit, button } = renderCard({ type, isPreviewMode });

    fireEvent.keyDown(button, { key: "Enter", metaKey: true });

    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});
