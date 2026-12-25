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
  useContactDirectories,
  useContactDirectoryTargetedSurveys,
  useCreateContactDirectory,
  useUpdateContactDirectory,
} from "./use-contact-directories";

const ORG_ID = "clorg11111111111111111111";
const LIST_URL = `/api/internal/contact-directories?organizationId=${ORG_ID}`;
const DIRECTORY = {
  id: "cldir1",
  name: "Northwind EU",
  matchingKey: "email",
  workspaces: [{ id: "w1", name: "HCP" }],
  isArchived: false,
  contactCount: 0,
};
const LIST = { directories: [DIRECTORY], workspaces: [{ id: "w1", name: "HCP", directoryId: "cldir1" }] };

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": status < 400 ? "application/json" : "application/problem+json" },
  });

/** Answers `fetch` by method and URL, so an extra refetch gets its route's answer rather than another's. */
const routeFetch = (routes: Record<string, Response[]>) =>
  vi.mocked(global.fetch).mockImplementation((input, init) => {
    const key = `${init?.method ?? "GET"} ${requestUrl(input)}`;
    const answers = routes[key];
    if (!answers) return Promise.reject(new Error(`Unexpected request: ${key}`));
    return Promise.resolve((answers.length > 1 ? answers.shift()! : answers[0]).clone());
  });

const requests = (method: string, url: string) =>
  vi
    .mocked(global.fetch)
    .mock.calls.filter(([input, init]) => requestUrl(input) === url && (init?.method ?? "GET") === method);

const wrapperFor = (queryClient: QueryClient) => {
  const Wrapper = ({ children }: { readonly children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  Wrapper.displayName = "UseContactDirectoriesTestWrapper";
  return Wrapper;
};

const newClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

describe("contact directory hooks", () => {
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("loads the organization's list", async () => {
    routeFetch({ [`GET ${LIST_URL}`]: [json({ data: LIST })] });
    const { result } = renderHook(() => useContactDirectories({ organizationId: ORG_ID }), {
      wrapper: wrapperFor(newClient()),
    });

    await waitFor(() => expect(result.current.data).toEqual(LIST));
  });

  test("creating a directory posts it and refetches the list, so the picker sees the new directory", async () => {
    routeFetch({
      [`GET ${LIST_URL}`]: [json({ data: LIST })],
      [`POST ${LIST_URL}`]: [json({ data: DIRECTORY }, 201)],
    });
    const wrapper = wrapperFor(newClient());
    const read = renderHook(() => useContactDirectories({ organizationId: ORG_ID }), { wrapper });
    await waitFor(() => expect(read.result.current.isSuccess).toBe(true));
    const { result } = renderHook(() => useCreateContactDirectory({ organizationId: ORG_ID }), { wrapper });

    const input = { name: "Northwind EU", matchingKey: "email" as const, workspaceIds: ["w1"] };
    await act(async () => {
      await result.current.mutateAsync(input);
    });

    const [, init] = requests("POST", LIST_URL)[0];
    expect(requestJsonBody(init)).toEqual(input);
    await waitFor(() => expect(requests("GET", LIST_URL)).toHaveLength(2));
  });

  test("updating a directory patches it by id and surfaces the route's problem as a V3ApiError", async () => {
    const patchUrl = "/api/internal/contact-directories/cldir1";
    routeFetch({
      [`GET ${LIST_URL}`]: [json({ data: LIST })],
      [`PATCH ${patchUrl}`]: [
        json({ status: 409, detail: "taken", code: "contact_directory_name_taken", requestId: "r" }, 409),
      ],
    });
    const { result } = renderHook(() => useUpdateContactDirectory({ organizationId: ORG_ID }), {
      wrapper: wrapperFor(newClient()),
    });

    let caught: unknown;
    await act(async () => {
      try {
        await result.current.mutateAsync({ directoryId: "cldir1", input: { name: "Taken" } });
      } catch (error) {
        caught = error;
      }
    });

    expect(caught).toBeInstanceOf(V3ApiError);
    expect(caught).toMatchObject({ status: 409, code: "contact_directory_name_taken" });
    expect(requestJsonBody(requests("PATCH", patchUrl)[0][1])).toEqual({ name: "Taken" });
  });

  test("reads the targeted surveys afresh each time the confirm step opens", async () => {
    const url = "/api/internal/contact-directories/cldir1/targeted-surveys";
    const targeted = { workspaces: [{ workspaceId: "w1", surveys: [], totalCount: 0 }] };
    routeFetch({ [`GET ${url}`]: [json({ data: targeted })] });
    const wrapper = wrapperFor(newClient());

    const first = renderHook(
      () => useContactDirectoryTargetedSurveys({ directoryId: "cldir1", enabled: true }),
      {
        wrapper,
      }
    );
    await waitFor(() => expect(first.result.current.data).toEqual(targeted));
    first.unmount();

    renderHook(() => useContactDirectoryTargetedSurveys({ directoryId: "cldir1", enabled: true }), {
      wrapper,
    });
    await waitFor(() => expect(requests("GET", url)).toHaveLength(2));
  });
});
