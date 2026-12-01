/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { type ReactNode, createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import { brandKitKeys } from "../lib/query";
import {
  useBrandKit,
  useBrandKits,
  useCreateBrandKit,
  useDeleteBrandKit,
  useUpdateBrandKit,
} from "./use-brand-kits";

const ORG_ID = "clorg11111111111111111111";
const KIT_ID = "clkit11111111111111111111";
const LIST_URL = `/api/internal/organizations/${ORG_ID}/brand-kits`;
const KIT_URL = `${LIST_URL}/${KIT_ID}`;
const KIT = {
  id: KIT_ID,
  name: "AEG",
  styling: { allowStyleOverwrite: true },
  logo: null,
  faviconUrl: null,
  availability: "all",
  isOrganizationDefault: false,
  defaultForWorkspaces: [],
  surveyCount: 3,
  customCss: null,
  linkPreviewImageUrl: null,
  logoPlacement: "topLeft",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": status < 400 ? "application/json" : "application/problem+json" },
  });

const routeFetch = (routes: Record<string, Response[]>) =>
  vi.mocked(global.fetch).mockImplementation(async (input, init) => {
    const key = `${init?.method ?? "GET"} ${String(input)}`;
    const answers = routes[key];
    if (!answers) throw new Error(`Unexpected request: ${key}`);
    return (answers.length > 1 ? answers.shift()! : answers[0]).clone();
  });

const requests = (method: string, url: string) =>
  vi
    .mocked(global.fetch)
    .mock.calls.filter(([input, init]) => String(input) === url && (init?.method ?? "GET") === method);

const wrapperFor = (queryClient: QueryClient) => {
  const Wrapper = ({ children }: { readonly children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  Wrapper.displayName = "UseBrandKitsTestWrapper";
  return Wrapper;
};

const newClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

describe("brand kit hooks", () => {
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("loads the organization's kits and one kit", async () => {
    routeFetch({ [`GET ${LIST_URL}`]: [json({ data: [KIT] })], [`GET ${KIT_URL}`]: [json({ data: KIT })] });
    const wrapper = wrapperFor(newClient());

    const list = renderHook(() => useBrandKits({ organizationId: ORG_ID }), { wrapper });
    const one = renderHook(() => useBrandKit({ organizationId: ORG_ID, brandKitId: KIT_ID }), { wrapper });

    await waitFor(() => expect(list.result.current.data).toEqual([KIT]));
    await waitFor(() => expect(one.result.current.data).toEqual(KIT));
  });

  test("creating a kit posts its name and refetches the list", async () => {
    routeFetch({
      [`GET ${LIST_URL}`]: [json({ data: [] }), json({ data: [KIT] })],
      [`POST ${LIST_URL}`]: [json({ data: KIT }, 201)],
    });
    const wrapper = wrapperFor(newClient());
    const list = renderHook(() => useBrandKits({ organizationId: ORG_ID }), { wrapper });
    await waitFor(() => expect(list.result.current.data).toEqual([]));
    const create = renderHook(() => useCreateBrandKit({ organizationId: ORG_ID }), { wrapper });

    await act(async () => {
      await create.result.current.mutateAsync({ name: "AEG" });
    });

    expect(JSON.parse(requests("POST", LIST_URL)[0][1]?.body as string)).toEqual({ name: "AEG" });
    await waitFor(() => expect(list.result.current.data).toEqual([KIT]));
  });

  test("saving a kit puts the saved kit in the cache and refetches the list", async () => {
    const saved = { ...KIT, name: "AEG Germany" };
    routeFetch({
      [`GET ${LIST_URL}`]: [json({ data: [KIT] }), json({ data: [saved] })],
      [`PATCH ${KIT_URL}`]: [json({ data: { kit: saved, customCssWarnings: [] } })],
    });
    const queryClient = newClient();
    const wrapper = wrapperFor(queryClient);
    const list = renderHook(() => useBrandKits({ organizationId: ORG_ID }), { wrapper });
    await waitFor(() => expect(list.result.current.data).toEqual([KIT]));
    const update = renderHook(() => useUpdateBrandKit({ organizationId: ORG_ID }), { wrapper });

    await act(async () => {
      await update.result.current.mutateAsync({ brandKitId: KIT_ID, input: { name: "AEG Germany" } });
    });

    expect(queryClient.getQueryData(brandKitKeys.detail(ORG_ID, KIT_ID))).toEqual(saved);
    await waitFor(() => expect(list.result.current.data).toEqual([saved]));
  });

  test("a kit in use is not deleted: the error carries what uses it", async () => {
    const usage = { surveys: [], surveyCount: 2, workspaces: [], isOrganizationDefault: false };
    routeFetch({
      [`GET ${LIST_URL}`]: [json({ data: [KIT] })],
      [`DELETE ${KIT_URL}`]: [
        json(
          { status: 409, title: "Conflict", detail: "in use", code: "brand_kit_in_use", details: usage },
          409
        ),
      ],
    });
    const wrapper = wrapperFor(newClient());
    const remove = renderHook(() => useDeleteBrandKit({ organizationId: ORG_ID }), { wrapper });

    let error: unknown;
    await act(async () => {
      error = await remove.result.current
        .mutateAsync({ brandKitId: KIT_ID })
        .catch((caught: unknown) => caught);
    });

    expect(error).toBeInstanceOf(V3ApiError);
    expect((error as V3ApiError).code).toBe("brand_kit_in_use");
    expect((error as V3ApiError).details).toEqual(usage);
  });
});
