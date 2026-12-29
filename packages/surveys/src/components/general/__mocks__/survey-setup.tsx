import { vi } from "vitest";
import type { AutoCloseWrapper } from "@/components/wrappers/auto-close-wrapper";
import type { StackedCardsContainer } from "@/components/wrappers/stacked-cards-container";
import type { BlockConditional } from "../block-conditional";
import { resetSurveyServices } from "./survey-services";

vi.mock("@/lib/recall", () => ({
  parseRecallInformation: (element: unknown) => element,
}));

vi.mock("@/components/general/block-conditional", () => ({
  BlockConditional: ({ block, onSubmit, onBack, isFirstBlock }: Parameters<typeof BlockConditional>[0]) => (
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
        data-first-block={String(isFirstBlock)}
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
  const resolveBlockIndex = (
    survey: Parameters<typeof StackedCardsContainer>[0]["survey"],
    currentBlockId: string
  ): number => {
    if (currentBlockId === "start") return -1;
    const blockIndex = survey.blocks.findIndex((block) => block.id === currentBlockId);
    return blockIndex === -1 ? survey.blocks.length : blockIndex;
  };

  return {
    StackedCardsContainer: ({
      currentBlockId,
      getCardContent,
      survey,
    }: Parameters<typeof StackedCardsContainer>[0]) => {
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
  AutoCloseWrapper: ({ children }: Parameters<typeof AutoCloseWrapper>[0]) => <>{children}</>,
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
  resetSurveyServices();
  vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
};
