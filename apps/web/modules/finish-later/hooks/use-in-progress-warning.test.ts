/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { type ReactNode, createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { jsonResponse, requestJsonBody } from "@/modules/api/lib/hook-test-utils";
import { useInProgressWarning } from "./use-in-progress-warning";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values: { count: number }) => `${key.split(".").at(-1)}:${values.count}`,
  }),
}));

const SURVEY_ID = "clsurvey11111111111111111";
const WARNING = "delete_response_in_progress_warning";
const CHECK_FAILED = "delete_response_in_progress_check_failed";

const answer = (hasResponseInProgress: boolean) => jsonResponse({ data: { hasResponseInProgress } });

const render = (initialProps: { responseIds: string[]; isOpen: boolean }) => {
  // The app's default client, retries included: a dialog must not wait for them.
  const client = new QueryClient();
  const wrapper = ({ children }: Readonly<{ children: ReactNode }>) =>
    createElement(QueryClientProvider, { client }, children);
  return renderHook((props) => useInProgressWarning({ surveyId: SURVEY_ID, ...props }), {
    wrapper,
    initialProps,
  });
};

describe("useInProgressWarning", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("asks only once the dialog opens, and is checking until the answer is there", async () => {
    vi.mocked(fetch).mockResolvedValue(answer(true));
    const { result, rerender } = render({ responseIds: ["r1"], isOpen: false });
    expect(result.current).toEqual({ isChecking: false, text: undefined });
    expect(fetch).not.toHaveBeenCalled();

    rerender({ responseIds: ["r1"], isOpen: true });
    expect(result.current).toEqual({ isChecking: true, text: undefined });

    await waitFor(() => expect(result.current).toEqual({ isChecking: false, text: `${WARNING}:1` }));
  });

  test("says nothing when no response is in progress", async () => {
    vi.mocked(fetch).mockResolvedValue(answer(false));
    const { result } = render({ responseIds: ["r1", "r2"], isOpen: true });

    await waitFor(() => expect(result.current).toEqual({ isChecking: false, text: undefined }));
  });

  test("a failed check warns that it is unknown, without trying again first", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ status: 500, detail: "" }, 500));
    const { result } = render({ responseIds: ["r1", "r2"], isOpen: true });

    await waitFor(() => expect(result.current).toEqual({ isChecking: false, text: `${CHECK_FAILED}:2` }));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test("opened again, it asks again instead of trusting the earlier answer", async () => {
    vi.mocked(fetch).mockImplementation(() => Promise.resolve(answer(true)));
    const { result, rerender } = render({ responseIds: ["r1"], isOpen: true });
    await waitFor(() => expect(result.current.text).toBe(`${WARNING}:1`));

    rerender({ responseIds: ["r1"], isOpen: false });
    vi.mocked(fetch).mockImplementation(() => Promise.resolve(answer(false)));
    rerender({ responseIds: ["r1"], isOpen: true });

    expect(result.current).toEqual({ isChecking: true, text: undefined });
    await waitFor(() => expect(result.current).toEqual({ isChecking: false, text: undefined }));
  });

  test("a selection above one request's cap is checked in batches, up to the first yes", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(answer(false)).mockResolvedValueOnce(answer(true));
    const responseIds = Array.from({ length: 2500 }, (_, index) => `r${index}`);
    const { result } = render({ responseIds, isOpen: true });

    await waitFor(() => expect(result.current.text).toBe(`${WARNING}:2500`));
    const sent = vi
      .mocked(fetch)
      .mock.calls.map(([, init]) => (requestJsonBody(init) as { responseIds: string[] }).responseIds);
    expect(sent.map((ids) => [ids[0], ids.length])).toEqual([
      ["r0", 1000],
      ["r1000", 1000],
    ]);
  });
});
