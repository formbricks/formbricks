/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { type ReactNode, createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  ENRICHMENT_POLL_INTERVAL_MS,
  ENRICHMENT_STALL_POLLS,
  type TEnrichmentStatusResponse,
} from "../lib/enrichment";
import { enrichmentStatusKeys } from "../lib/query";
import { useEnrichmentStatus } from "./use-enrichment-status";

function createWrapper(queryClient: QueryClient) {
  const Wrapper = ({ children }: Readonly<{ children: ReactNode }>) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  Wrapper.displayName = "UseEnrichmentStatusTestWrapper";
  return Wrapper;
}

const createQueryClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

const jsonResponse = (data: TEnrichmentStatusResponse) =>
  new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

describe("useEnrichmentStatus", () => {
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  test("fetches the enrichment status for the workspace", async () => {
    const fetchMock = vi.mocked(global.fetch);
    fetchMock.mockResolvedValue(
      jsonResponse({
        enrichments: [{ kind: "translation", eligible: 500, done: 480, failedTerminal: 0, pending: 20 }],
        unavailable: false,
      })
    );

    const { result } = renderHook(() => useEnrichmentStatus({ workspaceId: "w" }), {
      wrapper: createWrapper(createQueryClient()),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.enrichments).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v3/unify-feedback/enrichment-status?workspaceId=w",
      expect.objectContaining({ method: "GET", cache: "no-store" })
    );
  });

  test("keeps polling while work is pending", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = vi.mocked(global.fetch);
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        jsonResponse({
          enrichments: [{ kind: "sentiment", eligible: 500, done: 100, failedTerminal: 0, pending: 400 }],
          unavailable: false,
        })
      )
    );

    const { result } = renderHook(() => useEnrichmentStatus({ workspaceId: "w" }), {
      wrapper: createWrapper(createQueryClient()),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    await vi.advanceTimersByTimeAsync(11_000);

    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
  });

  test("stops polling once nothing is pending", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = vi.mocked(global.fetch);
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        jsonResponse({
          enrichments: [{ kind: "sentiment", eligible: 500, done: 500, failedTerminal: 0, pending: 0 }],
          unavailable: false,
        })
      )
    );

    const { result } = renderHook(() => useEnrichmentStatus({ workspaceId: "w" }), {
      wrapper: createWrapper(createQueryClient()),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    await vi.advanceTimersByTimeAsync(30_000);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("stops polling once the only remainder is permanently-failed records", async () => {
    // ENG-2375: before failedTerminal was subtracted, this shape (eligible=500, done=480, 20
    // permanently failed) reported pending=20 and polled forever for work that would never complete.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = vi.mocked(global.fetch);
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        jsonResponse({
          enrichments: [{ kind: "sentiment", eligible: 500, done: 480, failedTerminal: 20, pending: 0 }],
          unavailable: false,
        })
      )
    );

    const { result } = renderHook(() => useEnrichmentStatus({ workspaceId: "w" }), {
      wrapper: createWrapper(createQueryClient()),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    await vi.advanceTimersByTimeAsync(30_000);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("stops polling when the Hub is unavailable", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = vi.mocked(global.fetch);
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse({ enrichments: [], unavailable: true })));

    const { result } = renderHook(() => useEnrichmentStatus({ workspaceId: "w" }), {
      wrapper: createWrapper(createQueryClient()),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    await vi.advanceTimersByTimeAsync(30_000);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // ENG-2254: the last good answer still says work is pending, so before, a 401 (session expired in a tab
  // left open) or 403 (access revoked) kept the five-second interval going for as long as the tab lived.
  test.each([401, 403])("stops polling on a %i under the page's retry: 1 client", async (status) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = vi.mocked(global.fetch);
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          enrichments: [{ kind: "sentiment", eligible: 500, done: 100, failedTerminal: 0, pending: 400 }],
          unavailable: false,
        })
      )
      .mockImplementation(() =>
        Promise.resolve(
          new Response(JSON.stringify({ title: "Refused", status, detail: "refused" }), {
            status,
            headers: { "Content-Type": "application/problem+json" },
          })
        )
      );

    const { result } = renderHook(() => useEnrichmentStatus({ workspaceId: "w" }), {
      // Mirrors `EnrichmentStatusQueryClientProvider`, the client this hook ships under: one retry, so the
      // refusal is asked twice before the error lands and the interval is re-evaluated.
      wrapper: createWrapper(new QueryClient({ defaultOptions: { queries: { retry: 1 } } })),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    await vi.advanceTimersByTimeAsync(ENRICHMENT_POLL_INTERVAL_MS + 2000);
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  // ENG-8009: a residual that never drains (records that existed before an enrichment was switched on)
  // kept the five-second poll going for as long as the tab stayed open.
  describe("when pending stops moving", () => {
    const pendingResponse = (pending: number) =>
      jsonResponse({
        enrichments: [{ kind: "sentiment", eligible: 500, done: 500 - pending, failedTerminal: 0, pending }],
        unavailable: false,
      });

    const renderStalledHook = async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const fetchMock = vi.mocked(global.fetch);
      fetchMock.mockImplementation(() => Promise.resolve(pendingResponse(400)));

      const rendered = renderHook(() => useEnrichmentStatus({ workspaceId: "w" }), {
        wrapper: createWrapper(createQueryClient()),
      });
      await waitFor(() => expect(rendered.result.current.isSuccess).toBe(true));
      // The first read plus ENRICHMENT_STALL_POLLS unchanged ones.
      await vi.advanceTimersByTimeAsync(ENRICHMENT_STALL_POLLS * ENRICHMENT_POLL_INTERVAL_MS + 1000);
      return { ...rendered, fetchMock };
    };

    test("stops polling after the stall window of unchanged reads", async () => {
      const { result, fetchMock } = await renderStalledHook();

      expect(fetchMock).toHaveBeenCalledTimes(ENRICHMENT_STALL_POLLS + 1);
      await waitFor(() => expect(result.current.isStalled).toBe(true));

      await vi.advanceTimersByTimeAsync(2 * ENRICHMENT_POLL_INTERVAL_MS);
      expect(fetchMock).toHaveBeenCalledTimes(ENRICHMENT_STALL_POLLS + 1);
    });

    test("keeps polling while the pending total moves", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const fetchMock = vi.mocked(global.fetch);
      let pending = 400;
      fetchMock.mockImplementation(() => Promise.resolve(pendingResponse(pending)));

      const { result } = renderHook(() => useEnrichmentStatus({ workspaceId: "w" }), {
        wrapper: createWrapper(createQueryClient()),
      });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      // Unchanged for all but the last read of the window, then one change restarts the count.
      await vi.advanceTimersByTimeAsync((ENRICHMENT_STALL_POLLS - 1) * ENRICHMENT_POLL_INTERVAL_MS + 1000);
      pending = 399;
      await vi.advanceTimersByTimeAsync(ENRICHMENT_POLL_INTERVAL_MS);
      const callsAfterChange = fetchMock.mock.calls.length;
      expect(callsAfterChange).toBe(ENRICHMENT_STALL_POLLS + 1);

      await vi.advanceTimersByTimeAsync((ENRICHMENT_STALL_POLLS - 1) * ENRICHMENT_POLL_INTERVAL_MS);
      expect(fetchMock.mock.calls).toHaveLength(callsAfterChange + ENRICHMENT_STALL_POLLS - 1);
      expect(result.current.isStalled).toBe(false);
    });

    test("Refresh refetches and resumes polling", async () => {
      const { result, fetchMock } = await renderStalledHook();
      await waitFor(() => expect(result.current.isStalled).toBe(true));
      const stalledCalls = fetchMock.mock.calls.length;

      act(() => result.current.refresh());
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(stalledCalls + 1));
      await waitFor(() => expect(result.current.isStalled).toBe(false));

      await vi.advanceTimersByTimeAsync(2 * ENRICHMENT_POLL_INTERVAL_MS + 1000);
      expect(fetchMock).toHaveBeenCalledTimes(stalledCalls + 3);
    });

    test("the CSV import's invalidation resumes polling, even with pending unchanged", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const fetchMock = vi.mocked(global.fetch);
      fetchMock.mockImplementation(() => Promise.resolve(pendingResponse(400)));
      const queryClient = createQueryClient();

      const { result } = renderHook(() => useEnrichmentStatus({ workspaceId: "w" }), {
        wrapper: createWrapper(queryClient),
      });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      await vi.advanceTimersByTimeAsync(ENRICHMENT_STALL_POLLS * ENRICHMENT_POLL_INTERVAL_MS + 1000);
      await waitFor(() => expect(result.current.isStalled).toBe(true));
      const stalledCalls = fetchMock.mock.calls.length;

      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: enrichmentStatusKeys.all });
      });
      await waitFor(() => expect(result.current.isStalled).toBe(false));
      await vi.advanceTimersByTimeAsync(2 * ENRICHMENT_POLL_INTERVAL_MS + 1000);

      expect(fetchMock).toHaveBeenCalledTimes(stalledCalls + 3);
    });

    test("pending that drains and comes back gets a full stall window", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const fetchMock = vi.mocked(global.fetch);
      let pending = 5;
      fetchMock.mockImplementation(() => Promise.resolve(pendingResponse(pending)));
      const queryClient = createQueryClient();

      const { result } = renderHook(() => useEnrichmentStatus({ workspaceId: "w" }), {
        wrapper: createWrapper(queryClient),
      });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      await vi.advanceTimersByTimeAsync((ENRICHMENT_STALL_POLLS - 2) * ENRICHMENT_POLL_INTERVAL_MS + 1000);

      // Drained: the poll stops at zero. The import brings the same total back.
      pending = 0;
      await vi.advanceTimersByTimeAsync(ENRICHMENT_POLL_INTERVAL_MS);
      pending = 5;
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: enrichmentStatusKeys.all });
      });
      const callsAfterImport = fetchMock.mock.calls.length;

      await vi.advanceTimersByTimeAsync((ENRICHMENT_STALL_POLLS - 1) * ENRICHMENT_POLL_INTERVAL_MS);
      expect(fetchMock.mock.calls).toHaveLength(callsAfterImport + ENRICHMENT_STALL_POLLS - 1);
      expect(result.current.isStalled).toBe(false);
    });

    test("a remount resumes polling", async () => {
      const { unmount, fetchMock } = await renderStalledHook();
      unmount();
      const stalledCalls = fetchMock.mock.calls.length;

      const { result } = renderHook(() => useEnrichmentStatus({ workspaceId: "w" }), {
        wrapper: createWrapper(createQueryClient()),
      });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      await vi.advanceTimersByTimeAsync(2 * ENRICHMENT_POLL_INTERVAL_MS + 1000);

      expect(fetchMock).toHaveBeenCalledTimes(stalledCalls + 3);
      expect(result.current.isStalled).toBe(false);
    });
  });

  test("stays idle (no fetch) when workspaceId is empty", () => {
    const fetchMock = vi.mocked(global.fetch);

    const { result } = renderHook(() => useEnrichmentStatus({ workspaceId: "" }), {
      wrapper: createWrapper(createQueryClient()),
    });

    expect(result.current.fetchStatus).toBe("idle");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
