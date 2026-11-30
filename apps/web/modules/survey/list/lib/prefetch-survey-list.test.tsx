import { HydrationBoundary, QueryClientProvider, dehydrate } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { TFunction } from "i18next";
import { ReadonlyURLSearchParams, useSearchParams } from "next/navigation";
import { type ReactNode, createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { TWorkspaceConfigChannel } from "@formbricks/types/workspace";
import { listV3Surveys } from "@/app/api/v3/surveys/lib/operations";
import { makeQueryClient } from "@/modules/api/lib/query-client";
import { useSurveyListFilters } from "@/modules/survey/list/hooks/use-survey-list-filters";
import { useSurveys } from "@/modules/survey/list/hooks/use-surveys";
import { prefetchSurveyList } from "./prefetch-survey-list";
import { getSurveyFilterProperties } from "./table-filters";

vi.mock("@/app/api/v3/surveys/lib/operations", () => ({ listV3Surveys: vi.fn() }));

const WORKSPACE_ID = "workspace_1";
const LIMIT = 12;
const CHANNEL: TWorkspaceConfigChannel = null;
const t = ((key: string) => key) as unknown as TFunction;
const properties = getSurveyFilterProperties(t, { channel: CHANNEL, isVisibilityEnabled: true });
const session = { user: { id: "user_1" }, expires: "2099-01-01T00:00:00.000Z" };

const surveyListBody = {
  data: [
    {
      id: "survey_1",
      name: "Prefetched survey",
      workspaceId: WORKSPACE_ID,
      type: "link",
      status: "inProgress",
      createdAt: "2026-04-15T10:00:00.000Z",
      updatedAt: "2026-04-16T10:00:00.000Z",
      publishOn: null,
      archivedAt: null,
      responseCount: 3,
      completedResponseCount: 2,
      creator: { name: "Alice" },
      singleUse: null,
      visibility: "workspace",
      owner: { name: "Alice" },
      access: { via: "workspace", canManageVisibility: false },
    },
  ],
  meta: { limit: LIMIT, nextCursor: null, totalCount: 1, workspaceSurveyCount: 4 },
};

/**
 * The server half (prefetch, dehydrate) and the client half (hydrate, `useSurveyListFilters` reading the
 * same URL, `useSurveys`) as the page wires them. The client must read the prefetched page from the cache
 * on its first render and send no request of its own.
 */
const renderListAfterPrefetch = async (query: string) => {
  vi.mocked(useSearchParams).mockReturnValue(new ReadonlyURLSearchParams(new URLSearchParams(query)));
  const serverClient = makeQueryClient();
  await prefetchSurveyList({
    queryClient: serverClient,
    workspaceId: WORKSPACE_ID,
    limit: LIMIT,
    searchParams: new URLSearchParams(query),
    properties,
    channel: CHANNEL,
    authentication: session,
  });
  const state = dehydrate(serverClient);

  const browserClient = makeQueryClient();
  const wrapper = ({ children }: { readonly children: ReactNode }) =>
    createElement(
      QueryClientProvider,
      { client: browserClient },
      createElement(HydrationBoundary, { state }, children)
    );

  return renderHook(
    () => {
      const { listFilters, queryFilters } = useSurveyListFilters({ properties, channel: CHANNEL });
      return useSurveys({
        workspaceId: WORKSPACE_ID,
        limit: LIMIT,
        filters: queryFilters,
        enabled: listFilters !== null,
      });
    },
    { wrapper }
  );
};

describe("prefetchSurveyList", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    vi.mocked(listV3Surveys).mockImplementation(
      async () => new Response(JSON.stringify(surveyListBody), { status: 200 })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  test("the client reads the prefetched first page with no request of its own", async () => {
    const { result } = await renderListAfterPrefetch("");

    expect(result.current.surveys.map((survey) => survey.id)).toEqual(["survey_1"]);
    expect(result.current.surveys[0].createdAt).toEqual(new Date("2026-04-15T10:00:00.000Z"));
    expect(result.current.workspaceSurveyCount).toBe(4);
    expect(result.current.isLoading).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(listV3Surveys).toHaveBeenCalledWith(expect.objectContaining({ authentication: session }));
  });

  test("filters, search and sort in the URL shape the prefetched page and land under the client's key", async () => {
    const { result } = await renderListAfterPrefetch(
      "filter[status][in]=inProgress&filter[status][in]=paused&search=%20nps%20&sortBy=name"
    );

    const requested = vi.mocked(listV3Surveys).mock.calls[0][0].searchParams;
    expect(requested.get("workspaceId")).toBe(WORKSPACE_ID);
    expect(requested.get("limit")).toBe(String(LIMIT));
    expect(requested.getAll("filter[status][in]")).toEqual(["inProgress", "paused"]);
    expect(requested.get("filter[name][contains]")).toBe("nps");
    expect(requested.get("sortBy")).toBe("name");
    expect(requested.get("includeTotalCount")).toBeNull();

    expect(result.current.surveys.map((survey) => survey.id)).toEqual(["survey_1"]);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test("a sort the list does not offer falls back to the default on both sides", async () => {
    const { result } = await renderListAfterPrefetch("sortBy=nonsense");

    expect(vi.mocked(listV3Surveys).mock.calls[0][0].searchParams.get("sortBy")).toBe("relevance");
    expect(result.current.surveys).toHaveLength(1);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test("filters that can match nothing prefetch nothing, as the client asks nothing", async () => {
    await renderListAfterPrefetch("filter[status][equals]=draft&filter[status][notEquals]=draft");

    expect(listV3Surveys).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test("a failed prefetch stays out of the cache, so the client fetches the page itself", async () => {
    vi.mocked(listV3Surveys).mockResolvedValue(
      new Response(JSON.stringify({ title: "Forbidden", status: 403 }), { status: 403 })
    );
    vi.mocked(global.fetch).mockResolvedValue(new Response(JSON.stringify(surveyListBody), { status: 200 }));

    const { result } = await renderListAfterPrefetch("");

    expect(result.current.isLoading).toBe(true);
    await vi.waitFor(() => expect(result.current.surveys).toHaveLength(1));
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
});
