// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { type ReactNode, createElement } from "react";
import { expect, test, vi } from "vitest";
import { isPageHeld } from "@/lib/page-navigation";
import { useSurveyStatusChangeWithCreatives } from "./use-survey-linked-creatives";

const { readCreatives } = vi.hoisted(() => ({ readCreatives: vi.fn() }));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../components/creatives-access-provider", () => ({ useCreativesAccess: vi.fn() }));
vi.mock("../lib/access-rules", () => ({ hasCreatives: () => true }));
vi.mock("../lib/survey-side-api", () => ({
  pauseSurveyCreatives: vi.fn(),
  surveyLinkedCreativesKeys: { survey: (surveyId: string) => ["linked-creatives", surveyId] },
  surveyLinkedCreativesQuery: () => ({ queryKey: ["linked-creatives", "survey_1"], queryFn: readCreatives }),
}));

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(QueryClientProvider, { client: new QueryClient() }, children);

// Opening the survey editor loads a new page, which would drop a status change that is not sent yet.
test("a status change holds the page from the click until it is applied", async () => {
  const creatives = Promise.withResolvers<never[]>();
  readCreatives.mockReturnValue(creatives.promise);
  const applied = Promise.withResolvers<void>();
  const applyStatus = vi.fn(() => applied.promise);
  const { result } = renderHook(
    () =>
      useSurveyStatusChangeWithCreatives({
        workspaceId: "workspace_1",
        surveyId: "survey_1",
        currentStatus: "inProgress",
        applyStatus,
      }),
    { wrapper }
  );

  const change = result.current.requestStatusChange("paused");
  expect(applyStatus).not.toHaveBeenCalled();
  expect(isPageHeld()).toBe(true);

  creatives.resolve([]);
  await vi.waitFor(() => expect(applyStatus).toHaveBeenCalledWith("paused"));
  expect(isPageHeld()).toBe(true);

  applied.resolve();
  await act(() => change);
  expect(isPageHeld()).toBe(false);
});
