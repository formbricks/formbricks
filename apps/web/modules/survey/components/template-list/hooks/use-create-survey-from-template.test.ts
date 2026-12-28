// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { type ReactNode, createElement } from "react";
import { expect, test, vi } from "vitest";
import { createSurveyFromTemplate } from "@/modules/survey/components/template-list/lib/v3-template-client";
import {
  useCreateSurveyFromTemplate,
  useIsCreatingSurveyFromTemplate,
} from "./use-create-survey-from-template";

vi.mock("@/modules/survey/components/template-list/lib/v3-template-client", () => ({
  createSurveyFromTemplate: vi.fn(),
}));

const INPUT = {
  workspaceId: "w1",
  templateId: "nps",
  source: "catalog",
  surveyType: "link",
  defaultLanguage: "en-US",
} as const;

const setup = () => {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return {
    creator: renderHook(() => useCreateSurveyFromTemplate(), { wrapper }).result,
    // Another component of the same page.
    elsewhere: renderHook(() => useIsCreatingSurveyFromTemplate(), { wrapper }).result,
  };
};

test("the whole page knows of a create until it is answered; its own control stays busy while the editor loads", async () => {
  const { promise, resolve } = Promise.withResolvers<{ id: string }>();
  vi.mocked(createSurveyFromTemplate).mockReturnValueOnce(promise);
  const { creator, elsewhere } = setup();
  expect(elsewhere.current).toBe(false);

  let created: Promise<{ id: string }> | undefined;
  act(() => {
    created = creator.current.createSurvey(INPUT);
  });
  await waitFor(() => expect(elsewhere.current).toBe(true));
  expect(creator.current.isCreating).toBe(true);

  await act(async () => {
    resolve({ id: "s1" });
    await created;
  });
  await waitFor(() => expect(elsewhere.current).toBe(false));
  expect(creator.current.isCreating).toBe(true);
});

test("a failed create frees both", async () => {
  vi.mocked(createSurveyFromTemplate).mockRejectedValueOnce(new Error("failed"));
  const { creator, elsewhere } = setup();
  await act(async () => {
    await expect(creator.current.createSurvey(INPUT)).rejects.toThrow("failed");
  });
  await waitFor(() => expect(creator.current.isCreating).toBe(false));
  expect(elsewhere.current).toBe(false);
});
