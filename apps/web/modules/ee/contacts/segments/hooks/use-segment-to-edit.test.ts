/**
 * @vitest-environment jsdom
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { TBaseFilters, TSegmentWithSurveyRefs } from "@formbricks/types/segment";
import { createQueryWrapper, jsonResponse as json, routeFetch } from "@/modules/api/lib/hook-test-utils";
import { contactQueryKeys } from "../../lib/query-keys";
import { useSegmentToEdit } from "./use-segment-to-edit";

const SEGMENT_ID = "clsegment1111111111111111";
const SURVEY_ID = "clsurvey11111111111111111";
const WORKSPACE_ID = "clwork1111111111111111111";
const ISO = "2026-10-01T10:00:00.000Z";
const URL = `GET /api/internal/segments/${SEGMENT_ID}?workspaceId=${WORKSPACE_ID}`;

const lockedRule = [
  {
    id: "filter_1",
    connector: null,
    resource: {
      id: "resource_1",
      root: { type: "surveyInteraction" },
      qualifier: { operator: "haveSeen" },
      value: {
        surveyScope: "specific",
        surveyIds: [],
        within: { amount: 30, unit: "days" },
        hiddenSurveyCount: 2,
      },
    },
  },
] as unknown as TBaseFilters;

/** The list row, as the page loaded it: before the rename, without `hiddenSurveyCount`. */
const row: TSegmentWithSurveyRefs = {
  id: SEGMENT_ID,
  createdAt: new Date(ISO),
  updatedAt: new Date(ISO),
  title: "Old title",
  description: null,
  isPrivate: false,
  filters: [],
  workspaceId: WORKSPACE_ID,
  surveys: [SURVEY_ID],
  activeSurveys: [{ id: SURVEY_ID, name: "Onboarding" }],
  inactiveSurveys: [],
};

const resource = {
  id: SEGMENT_ID,
  createdAt: ISO,
  updatedAt: "2026-10-02T10:00:00.000Z",
  title: "Renamed",
  description: null,
  isPrivate: false,
  filters: lockedRule,
  workspaceId: WORKSPACE_ID,
  surveys: [SURVEY_ID],
};

/** The hook, with `row` opened as a click on it would. */
const renderOpened = (wrapper: ReturnType<typeof createQueryWrapper>["wrapper"]) => {
  const rendered = renderHook(() => useSegmentToEdit(WORKSPACE_ID), { wrapper });
  act(() => rendered.result.current.open(row));
  return rendered;
};

const seedEarlierRead = (queryClient: ReturnType<typeof createQueryWrapper>["queryClient"]) =>
  queryClient.setQueryData(contactQueryKeys.segmentDetail(WORKSPACE_ID, SEGMENT_ID), {
    ...resource,
    title: "Old title",
    createdAt: new Date(ISO),
    updatedAt: new Date(ISO),
  });

describe("useSegmentToEdit (ENG-7539)", () => {
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("opens the segment as read now, its locked rule included, keeping the row's survey names", async () => {
    routeFetch({ [URL]: [json({ data: resource })] });

    const { result } = renderOpened(createQueryWrapper().wrapper);

    // Never the stale row while the read is on its way.
    expect(result.current.segment).toBeNull();
    await waitFor(() => expect(result.current.segment).not.toBeNull());
    expect(result.current.segment).toMatchObject({
      title: "Renamed",
      filters: lockedRule,
      updatedAt: new Date("2026-10-02T10:00:00.000Z"),
      activeSurveys: row.activeSurveys,
    });
  });

  test("never opens an earlier read still in the cache while the new one is on its way", async () => {
    let answer: (response: Response) => void = () => undefined;
    vi.mocked(global.fetch).mockImplementation(() => new Promise<Response>((resolve) => (answer = resolve)));
    const { queryClient, wrapper } = createQueryWrapper();
    seedEarlierRead(queryClient);

    const { result } = renderOpened(wrapper);

    expect(result.current.segment).toBeNull();
    await act(async () => answer(json({ data: resource })));
    await waitFor(() => expect(result.current.segment).toMatchObject({ title: "Renamed" }));
  });

  test("opens nothing for a segment that can't be read, and says why", async () => {
    routeFetch({ [URL]: [json({ title: "Forbidden", status: 403, detail: "Forbidden" }, 403)] });

    const { result } = renderOpened(createQueryWrapper().wrapper);

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.segment).toBeNull();
  });

  test("never opens an earlier read still in the cache when the new one fails", async () => {
    routeFetch({ [URL]: [json({ title: "Unavailable", status: 503, detail: "Unavailable" }, 503)] });
    const { queryClient, wrapper } = createQueryWrapper();
    seedEarlierRead(queryClient);

    const { result } = renderOpened(wrapper);

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.segment).toBeNull();
  });

  test("keeps an opened segment when a background refetch fails", async () => {
    routeFetch({
      [URL]: [
        json({ data: resource }),
        json({ title: "Unavailable", status: 503, detail: "Unavailable" }, 503),
      ],
    });
    const { queryClient, wrapper } = createQueryWrapper();
    const { result } = renderOpened(wrapper);
    await waitFor(() => expect(result.current.segment).not.toBeNull());

    await act(() => queryClient.refetchQueries());

    await waitFor(() => expect(queryClient.getQueryCache().getAll()[0].state.status).toBe("error"));
    expect(result.current.error).toBeNull();
    expect(result.current.segment).toMatchObject({ title: "Renamed" });
  });

  test("keeps the read on its way when the open row is clicked again", async () => {
    routeFetch({ [URL]: [json({ data: resource })] });
    const { result } = renderOpened(createQueryWrapper().wrapper);

    act(() => result.current.open(row));

    await waitFor(() => expect(result.current.segment).toMatchObject({ title: "Renamed" }));
  });

  test("asks nothing while no row is open", () => {
    const { result } = renderHook(() => useSegmentToEdit(WORKSPACE_ID), {
      wrapper: createQueryWrapper().wrapper,
    });

    expect(result.current.segment).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
