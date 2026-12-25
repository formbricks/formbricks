/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TChartQuery } from "@formbricks/types/analysis";
import { useChartAutoRun } from "./use-chart-auto-run";

const preview = vi.hoisted(() => vi.fn());
vi.mock("./use-chart-query", () => ({
  useChartQuery: () => ({ isLoading: false, error: null, runQuery: preview }),
}));

beforeEach(() => {
  vi.useFakeTimers();
  preview.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

const by = (...dimensions: string[]): TChartQuery => ({ measures: ["FeedbackRecords.count"], dimensions });
const toJson = (query: TChartQuery | undefined) => JSON.stringify(query ?? {});

const setup = (currentQuery: TChartQuery) => {
  const onChartGenerated = vi.fn();
  const { rerender } = renderHook(
    (props: { currentQuery: TChartQuery }) =>
      useChartAutoRun({
        workspaceId: "ws",
        feedbackDirectoryId: "ds",
        chartType: "bar",
        onChartGenerated,
        isComplete: true,
        toComparableJson: toJson,
        toAdoptedJson: toJson,
        onInitialQuery: vi.fn(),
        ...props,
      }),
    { initialProps: { currentQuery } }
  );
  return { onChartGenerated, edit: (query: TChartQuery) => rerender({ currentQuery: query }) };
};

/** A preview that answers when told to. */
const holdPreview = () => {
  let answer = (_result: unknown) => {};
  preview.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
  return (query: TChartQuery) =>
    act(() => {
      answer({ query, data: [] });
      return Promise.resolve();
    });
};
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

test("hands over the result of the query the form still holds", async () => {
  const answer = holdPreview();
  const { onChartGenerated } = setup(by("a"));
  await wait(500);
  await answer(by("a"));
  expect(onChartGenerated).toHaveBeenCalledWith({ query: by("a"), data: [], chartType: "bar" });
});

test("leaves out a result that arrives after another edit, and runs the edit", async () => {
  const answer = holdPreview();
  const { onChartGenerated, edit } = setup(by("a"));
  await wait(500);
  edit(by("a", "b"));
  await answer(by("a"));
  expect(onChartGenerated).not.toHaveBeenCalled();

  preview.mockResolvedValue({ query: by("a", "b"), data: [] });
  await wait(500);
  expect(preview).toHaveBeenLastCalledWith(by("a", "b"), "bar", undefined);
  expect(onChartGenerated).toHaveBeenCalledTimes(1);
});

test("runs a query again when the form returns to it after its result was left out", async () => {
  const answer = holdPreview();
  const { onChartGenerated, edit } = setup(by("a"));
  await wait(500);
  edit(by("a", "b"));
  await answer(by("a"));
  edit(by("a"));

  preview.mockResolvedValue({ query: by("a"), data: [] });
  await wait(500);
  expect(onChartGenerated).toHaveBeenCalledWith({ query: by("a"), data: [], chartType: "bar" });
});
