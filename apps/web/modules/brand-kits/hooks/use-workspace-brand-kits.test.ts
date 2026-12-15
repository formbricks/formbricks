/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { type ReactNode, createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { requestJsonBody, requestUrl } from "@/modules/api/lib/hook-test-utils";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import {
  useBrandKitPreviewCss,
  useSetWorkspaceDefaultBrandKit,
  useWorkspaceBrandKits,
} from "./use-workspace-brand-kits";

const WORKSPACE_ID = "clwork1111111111111111111";
const LIST_URL = `/api/internal/workspaces/${WORKSPACE_ID}/brand-kits`;
const DEFAULT_URL = `/api/internal/workspaces/${WORKSPACE_ID}/default-brand-kit`;
const AEG = {
  id: "clkitaeg11111111111111111",
  name: "AEG",
  styling: { allowStyleOverwrite: true },
  logo: null,
  isWorkspaceDefault: true,
};
const PRO = {
  id: "clkitpro11111111111111111",
  name: "Electrolux Professional",
  styling: { allowStyleOverwrite: false },
  logo: null,
  isWorkspaceDefault: false,
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": status < 400 ? "application/json" : "application/problem+json" },
  });

/** Answers `fetch` by method and URL; the last answer of a route repeats. */
const routeFetch = (routes: Record<string, Response[]>) =>
  vi.mocked(global.fetch).mockImplementation(async (input, init) => {
    const key = `${init?.method ?? "GET"} ${requestUrl(input)}`;
    const answers = routes[key];
    if (!answers) throw new Error(`Unexpected request: ${key}`);
    return (answers.length > 1 ? answers.shift()! : answers[0]).clone();
  });

const wrapperFor = (queryClient: QueryClient) => {
  const Wrapper = ({ children }: { readonly children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  Wrapper.displayName = "UseWorkspaceBrandKitsTestWrapper";
  return Wrapper;
};

const newClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

describe("workspace brand kit hooks", () => {
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("loads the kits the workspace's pickers offer", async () => {
    routeFetch({ [`GET ${LIST_URL}`]: [json({ data: [AEG, PRO] })] });
    const { result } = renderHook(() => useWorkspaceBrandKits({ workspaceId: WORKSPACE_ID }), {
      wrapper: wrapperFor(newClient()),
    });

    await waitFor(() => expect(result.current.data).toEqual([AEG, PRO]));
  });

  test("setting the workspace default puts the kit and refetches the list, so the card shows the new default", async () => {
    routeFetch({
      [`GET ${LIST_URL}`]: [
        json({ data: [AEG, PRO] }),
        json({
          data: [
            { ...AEG, isWorkspaceDefault: false },
            { ...PRO, isWorkspaceDefault: true },
          ],
        }),
      ],
      [`PUT ${DEFAULT_URL}`]: [json({ data: { workspaceId: WORKSPACE_ID, defaultBrandKitId: PRO.id } })],
    });
    const wrapper = wrapperFor(newClient());
    const { result } = renderHook(
      () => ({
        list: useWorkspaceBrandKits({ workspaceId: WORKSPACE_ID }),
        setDefault: useSetWorkspaceDefaultBrandKit({ workspaceId: WORKSPACE_ID }),
      }),
      { wrapper }
    );
    await waitFor(() => expect(result.current.list.data).toEqual([AEG, PRO]));

    await act(() => result.current.setDefault.mutateAsync(PRO.id));

    const put = vi
      .mocked(global.fetch)
      .mock.calls.find(([input, init]) => requestUrl(input) === DEFAULT_URL && init?.method === "PUT");
    expect(requestJsonBody(put?.[1])).toEqual({ brandKitId: PRO.id });
    await waitFor(() =>
      expect(result.current.list.data?.find((kit) => kit.isWorkspaceDefault)?.id).toBe(PRO.id)
    );
  });

  test("loads a picked kit's delivered CSS for the preview, only once enabled", async () => {
    const cssUrl = `/api/internal/workspaces/${WORKSPACE_ID}/brand-kits/${PRO.id}/css`;
    routeFetch({ [`GET ${cssUrl}`]: [json({ data: { compiled: { light: "a{}" } } })] });
    const { result, rerender } = renderHook(
      ({ enabled }) => useBrandKitPreviewCss({ workspaceId: WORKSPACE_ID, brandKitId: PRO.id, enabled }),
      { wrapper: wrapperFor(newClient()), initialProps: { enabled: false } }
    );
    expect(global.fetch).not.toHaveBeenCalled();

    rerender({ enabled: true });

    await waitFor(() => expect(result.current.data).toEqual({ compiled: { light: "a{}" } }));
  });

  test("a refused default change surfaces the API error", async () => {
    routeFetch({
      [`GET ${LIST_URL}`]: [json({ data: [AEG, PRO] })],
      [`PUT ${DEFAULT_URL}`]: [json({ title: "Forbidden", status: 403, detail: "Forbidden" }, 403)],
    });
    const { result } = renderHook(() => useSetWorkspaceDefaultBrandKit({ workspaceId: WORKSPACE_ID }), {
      wrapper: wrapperFor(newClient()),
    });

    await expect(act(() => result.current.mutateAsync(PRO.id))).rejects.toBeInstanceOf(V3ApiError);
  });
});
