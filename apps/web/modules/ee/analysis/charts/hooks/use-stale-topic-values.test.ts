/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement } from "react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { listChartFieldValues } from "@/modules/ee/analysis/lib/api-client";
import { FIELD_VALUE_LOOKUP_LIMIT } from "@/modules/ee/analysis/lib/dimension-value-lookup";
import { chartFieldValuesQuery } from "./chart-field-values-query";
import { useStaleTopicValues } from "./use-stale-topic-values";

vi.mock("@/modules/ee/analysis/lib/api-client", () => ({ listChartFieldValues: vi.fn() }));

const SCOPE = { workspaceId: "ws_1", datasetId: "ds_1", field: "FeedbackRecords.responseTopic" };
const FIRST_PAGE = Array.from({ length: FIELD_VALUE_LOOKUP_LIMIT }, (_, i) => ({ value: `Topic ${i}` }));

describe("useStaleTopicValues (ENG-6989)", () => {
  let queryClient: QueryClient;
  let beyondIsCurrent: boolean;
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  const searches = () =>
    vi.mocked(listChartFieldValues).mock.calls.filter(([{ search }]) => search === "Beyond").length;

  beforeEach(() => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    beyondIsCurrent = true;
    vi.mocked(listChartFieldValues).mockReset();
    vi.mocked(listChartFieldValues).mockImplementation(({ search }) => {
      if (!search) return Promise.resolve(FIRST_PAGE as never);
      return Promise.resolve(
        (beyondIsCurrent ? [{ value: "Beyond" }] : [{ value: "Beyond renamed" }]) as never
      );
    });
  });

  test("checks a picked topic beyond the first page again when that page is read again", async () => {
    const { result } = renderHook(
      () => useStaleTopicValues({ ...SCOPE, picked: ["Topic 1", "Beyond"], enabled: true }),
      { wrapper }
    );
    await waitFor(() => expect(searches()).toBe(1));
    expect(result.current).toEqual([]);

    // Renamed on the Topics page; opening the value picker reads the first page again, as this does.
    beyondIsCurrent = false;
    await act(() =>
      queryClient.refetchQueries({ queryKey: chartFieldValuesQuery(SCOPE).queryKey, exact: true })
    );

    await waitFor(() => expect(result.current).toEqual(["Beyond"]));
    expect(searches()).toBe(2);
  });

  test("asks nothing for a field that is no topic field", () => {
    const { result } = renderHook(
      () =>
        useStaleTopicValues({ ...SCOPE, field: "FeedbackRecords.sourceName", picked: ["x"], enabled: false }),
      { wrapper }
    );

    expect(result.current).toEqual([]);
    expect(listChartFieldValues).not.toHaveBeenCalled();
  });
});
