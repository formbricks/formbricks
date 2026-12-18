import { cleanup, render } from "@testing-library/preact";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { TSurveyRedirectUrlCard } from "@formbricks/types/surveys/types";
import { buildSurvey } from "./__fixtures__/rendered-survey";
import { EndingCard } from "./ending-card";

afterEach(() => {
  cleanup();
});

const redirectTo = (id: string, url: string): TSurveyRedirectUrlCard => ({
  id,
  type: "redirectToUrl",
  url,
  label: id,
});

const ending = (
  endingCard: TSurveyRedirectUrlCard,
  onOpenExternalURL: (url: string) => void,
  responseData: Record<string, string> = {}
) => (
  <EndingCard
    survey={buildSurvey()}
    endingCard={endingCard}
    isRedirectDisabled={false}
    isResponseSendingFinished
    autoFocusEnabled={false}
    isCurrent
    languageCode="default"
    responseData={responseData}
    variablesData={{}}
    onOpenExternalURL={onOpenExternalURL}
    isPreviewMode={false}
    fullSizeCards={false}
  />
);

describe("EndingCard auto-redirect", () => {
  test("redirects once per ending, and a different ending in the same card still redirects", () => {
    const onOpenExternalURL = vi.fn();
    const { rerender } = render(ending(redirectTo("ending-a", "https://example.com/a"), onOpenExternalURL));

    // A new recall map re-runs the effect for the same ending: no second navigation.
    rerender(ending(redirectTo("ending-a", "https://example.com/a?again"), onOpenExternalURL));
    rerender(ending(redirectTo("ending-b", "https://example.com/b"), onOpenExternalURL));

    expect(onOpenExternalURL.mock.calls).toStrictEqual([
      ["https://example.com/a"],
      ["https://example.com/b"],
    ]);
  });

  test("an ending whose URL is unsafe until the ID arrives redirects once the ID makes it valid", () => {
    // Without the ID the URL resolves to `https://`, which the safety check refuses (ENG-6864).
    const onOpenExternalURL = vi.fn();
    const endingCard = redirectTo("ending-a", "https://#recall:responseId/fallback:#");
    const { rerender } = render(ending(endingCard, onOpenExternalURL));
    expect(onOpenExternalURL).not.toHaveBeenCalled();

    rerender(ending(endingCard, onOpenExternalURL, { responseId: "r1" }));
    rerender(ending(endingCard, onOpenExternalURL, { responseId: "r2" }));

    expect(onOpenExternalURL.mock.calls).toStrictEqual([["https://r1"]]);
  });
});
