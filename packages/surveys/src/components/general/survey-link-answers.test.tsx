import { cleanup, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { ENDING_HEADLINE, buildSurvey, i18n, renderSurvey, screen } from "./__fixtures__/rendered-survey";

/**
 * An email embed's link on a survey this browser already started (ADR 0124), through the real survey tree:
 * what a new click does to the page the survey opens on. The replay is `lib/continue-response.test.ts`.
 */

afterEach(cleanup);

const text = (id: string) => ({
  id,
  type: "openText",
  headline: i18n(id),
  required: false,
  inputType: "text",
  charLimit: { enabled: false },
});

const open = (props: Partial<SurveyContainerProps>) => {
  const onResponse = vi.fn<NonNullable<SurveyContainerProps["onResponse"]>>();
  renderSurvey(buildSurvey({ elements: [text("reason"), text("details")] }), {
    isPreviewMode: false,
    skipPrefilled: true,
    onResponse,
    ...props,
  });
  return onResponse;
};

const earlier = {
  id: "r1",
  data: { reason: "4", details: "Slow" },
  ttc: { reason: 0, details: 9 },
  language: null,
};

describe("a link with answers on a continued survey", () => {
  test("a new answer on the last page finishes the survey, as a first click would", async () => {
    const onResponse = open({
      continuedResponse: earlier,
      prefillResponseData: { details: "Fast" },
      linkAnswers: "details=Fast",
      applyLinkAnswers: true,
    });

    await screen.findAllByText(ENDING_HEADLINE);
    await waitFor(() => {
      expect(onResponse).toHaveBeenCalledTimes(1);
    });
    expect(onResponse.mock.calls[0][0]).toMatchObject({ data: { details: "Fast" }, finished: true });
  });

  test("answers that aren't a new click are ignored on every page", async () => {
    const onResponse = open({
      continuedResponse: earlier,
      prefillResponseData: { details: "Fast" },
      linkAnswers: "details=Fast",
    });

    await waitFor(() => {
      expect(screen.getByDisplayValue("Slow")).toBeTruthy();
    });
    expect(onResponse).not.toHaveBeenCalled();
  });
});
