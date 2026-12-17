/**
 * @vitest-environment jsdom
 */
import { QueryClient } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { dashboardQueryWrapper } from "./__fixtures__/dashboard-query-wrapper";
import { useDashboard } from "./use-dashboard";

const DASHBOARD_ID = "cldb000000000000000000001";

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

describe("useDashboard", () => {
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  test("reads as oneself when a shared link carries an unapproved View as member", async () => {
    window.history.replaceState(null, "", "/?viewAs=someone");
    fetchMock.mockResolvedValueOnce(Response.json({ data: { id: DASHBOARD_ID, widgets: [] } }));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { result } = renderHook(() => useDashboard(DASHBOARD_ID), {
      wrapper: dashboardQueryWrapper(queryClient, null),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(fetchMock.mock.calls[0][0]).toBe(`/api/v3/dashboards/${DASHBOARD_ID}`);
  });

  test("a fresh cached dashboard cannot answer for a different member", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    const read = (viewAs: string | null) =>
      renderHook(() => useDashboard(DASHBOARD_ID), { wrapper: dashboardQueryWrapper(client, viewAs) });
    const response = (name: string) => Response.json({ data: { id: DASHBOARD_ID, name, widgets: [] } });
    fetchMock
      .mockResolvedValueOnce(response("Own dashboard"))
      .mockResolvedValueOnce(response("Member dashboard"));

    const own = read(null);
    await waitFor(() => expect(own.result.current.data?.name).toBe("Own dashboard"));
    const member = read("chosen");
    await waitFor(() => expect(member.result.current.data?.name).toBe("Member dashboard"));
    expect(fetchMock.mock.calls[1][0]).toBe(`/api/v3/dashboards/${DASHBOARD_ID}?viewAs=chosen`);
  });

  test("reads the dashboard under its detail key, so a write to it can invalidate exactly that", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({
        data: {
          id: DASHBOARD_ID,
          workspaceId: "clws000000000000000000001",
          name: "Matchday",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-03T10:00:00.123Z",
          widgets: [],
        },
      })
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { result } = renderHook(() => useDashboard(DASHBOARD_ID), {
      wrapper: dashboardQueryWrapper(queryClient, null),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.queryKey).toEqual(["dashboards", "detail", DASHBOARD_ID]);
    expect(result.current.data).toMatchObject({ id: DASHBOARD_ID, updatedAt: "2026-01-03T10:00:00.123Z" });
    expect(queryClient.getQueryData(result.current.queryKey)).toEqual(result.current.data);
    expect(fetchMock.mock.calls[0][0]).toBe(`/api/v3/dashboards/${DASHBOARD_ID}`);
  });
});
