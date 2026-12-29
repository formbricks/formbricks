/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { type ReactNode, createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  useResetSurveyPreviewLink,
  useSetSurveyPreviewLinkEnabled,
  useSurveyPreviewLink,
} from "./use-survey-preview-link";

const off = { enabled: false, link: null };
const on = { enabled: true, link: "https://surveys.example.com/preview/first" };
const reset = { enabled: true, link: "https://surveys.example.com/preview/second" };

const ok = (data: unknown) => Response.json({ data });
const refused = () => Response.json({ status: 403, detail: "Forbidden", code: "forbidden" }, { status: 403 });

/** The dialog's three hooks over one cache, as the dialog uses them. */
const renderHooks = async () => {
  const queryClient = new QueryClient();
  const wrapper = ({ children }: { readonly children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  const view = renderHook(
    () => ({
      query: useSurveyPreviewLink({ surveyId: "survey_1", enabled: true }),
      set: useSetSurveyPreviewLinkEnabled("survey_1"),
      reset: useResetSurveyPreviewLink("survey_1"),
    }),
    { wrapper }
  );
  await waitFor(() => expect(view.result.current.query.isSuccess).toBe(true));
  return view;
};

describe("survey preview link hooks", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("turning the link on shows its address without asking again", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(ok(off)).mockResolvedValueOnce(ok(on));
    const { result } = await renderHooks();

    await act(() => result.current.set.mutateAsync(true));

    await waitFor(() => expect(result.current.query.data).toEqual(on));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenLastCalledWith(
      "/api/v3/surveys/survey_1/preview-link",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ enabled: true }) })
    );
  });

  test("a refused change leaves the link as the server has it", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(ok(off))
      .mockResolvedValueOnce(refused())
      .mockResolvedValueOnce(ok(off));
    const { result } = await renderHooks();

    await act(() => expect(result.current.set.mutateAsync(true)).rejects.toMatchObject({ status: 403 }));

    expect(result.current.query.data).toEqual(off);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  test("a reset shows the new address", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(ok(on)).mockResolvedValueOnce(ok(reset));
    const { result } = await renderHooks();

    await act(() => result.current.reset.mutateAsync());

    await waitFor(() => expect(result.current.query.data).toEqual(reset));
    expect(fetch).toHaveBeenLastCalledWith(
      "/api/v3/surveys/survey_1/preview-link/reset",
      expect.objectContaining({ method: "POST" })
    );
  });

  test("a read that starts while a reset is running can't bring the old address back", async () => {
    const pending = { read: Promise.withResolvers<Response>(), reset: Promise.withResolvers<Response>() };
    vi.mocked(fetch)
      .mockResolvedValueOnce(ok(on))
      .mockReturnValueOnce(pending.reset.promise)
      .mockReturnValueOnce(pending.read.promise);
    const { result } = await renderHooks();

    await act(async () => {
      const resetting = result.current.reset.mutateAsync();
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
      void result.current.query.refetch();
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
      pending.reset.resolve(ok(reset));
      await resetting;
      pending.read.resolve(ok(on));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(result.current.query.data).toEqual(reset);
  });
});
