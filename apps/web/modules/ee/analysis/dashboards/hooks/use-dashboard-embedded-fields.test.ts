/**
 * @vitest-environment jsdom
 */
import { QueryClient } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { dashboardQueryWrapper } from "./__fixtures__/dashboard-query-wrapper";
import { useDashboardEmbeddedFields } from "./use-dashboard-embedded-fields";

const DASHBOARD_ID = "cldb000000000000000000001";
const PLAN = "FeedbackRecords.ed_plan_64879f7d";
const TIER = "FeedbackRecords.ed_tier_0a1b2c3d";

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
let queryClient: QueryClient;
let wrapper: ReturnType<typeof dashboardQueryWrapper>;

const fieldsResponse = (...fields: Array<{ name: string; key: string }>) =>
  Response.json({
    data: { fields: fields.map((field) => ({ ...field, label: field.key })), topicFields: [] },
  });

describe("useDashboardEmbeddedFields", () => {
  beforeEach(() => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    wrapper = dashboardQueryWrapper(queryClient, null);
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  test("reads the dashboard's filter fields once, through the dashboard, and only while enabled", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(fieldsResponse({ name: PLAN, key: "Plan" }, { name: TIER, key: "Tier" }))
    );

    const disabled = renderHook(
      () => useDashboardEmbeddedFields({ dashboardId: DASHBOARD_ID, datasetIds: ["ds1"], enabled: false }),
      { wrapper }
    );
    expect(disabled.result.current.embeddedFields).toEqual([]);
    expect(disabled.result.current.isLoading).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    const { result } = renderHook(
      () => useDashboardEmbeddedFields({ dashboardId: DASHBOARD_ID, datasetIds: ["ds1", "ds2", "ds1"] }),
      { wrapper }
    );
    expect(result.current.isLoading).toBe(true);
    await waitFor(() => expect(result.current.embeddedFields).toHaveLength(2));
    expect(result.current.error).toBeNull();
    expect(result.current.embeddedFields).toEqual([
      { name: PLAN, key: "Plan" },
      { name: TIER, key: "Tier" },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(`/api/v3/dashboards/${DASHBOARD_ID}/filter-fields`);
  });

  test("hands on the topic fields the dashboard lists, none by default (ENG-6990)", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        Response.json({
          data: { fields: [], topicFields: [{ name: "FeedbackRecords.topic", label: "Topic" }] },
        })
      )
    );
    const { result } = renderHook(
      () => useDashboardEmbeddedFields({ dashboardId: DASHBOARD_ID, datasetIds: ["ds1"] }),
      { wrapper }
    );
    expect(result.current.topicFields).toEqual([]);
    await waitFor(() => expect(result.current.topicFields).toEqual([{ name: "FeedbackRecords.topic" }]));
  });

  test("reads filter fields as the member chosen by the server page", async () => {
    fetchMock.mockResolvedValueOnce(fieldsResponse());

    renderHook(() => useDashboardEmbeddedFields({ dashboardId: DASHBOARD_ID, datasetIds: ["ds1"] }), {
      wrapper: dashboardQueryWrapper(queryClient, "chosen"),
    });

    await waitFor(() =>
      expect(fetchMock.mock.calls[0][0]).toBe(
        `/api/v3/dashboards/${DASHBOARD_ID}/filter-fields?viewAs=chosen`
      )
    );
  });

  test("asks nothing for a dashboard without charts", () => {
    const { result } = renderHook(
      () => useDashboardEmbeddedFields({ dashboardId: DASHBOARD_ID, datasetIds: [] }),
      { wrapper }
    );
    expect(result.current.embeddedFields).toEqual([]);
    expect(result.current.isLoading).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("reports a failed read so the editor can say so and retry, instead of raw member names", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(Response.json({ title: "Boom", status: 500, detail: "Boom" }, { status: 500 }))
    );

    const { result } = renderHook(
      () => useDashboardEmbeddedFields({ dashboardId: DASHBOARD_ID, datasetIds: ["ds1"] }),
      { wrapper }
    );
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.isLoading).toBe(false);
    expect(result.current.embeddedFields).toEqual([]);

    fetchMock.mockImplementation(() => Promise.resolve(fieldsResponse({ name: PLAN, key: "Plan" })));
    result.current.retry();
    await waitFor(() => expect(result.current.embeddedFields).toHaveLength(1));
    expect(result.current.error).toBeNull();
  });
});
