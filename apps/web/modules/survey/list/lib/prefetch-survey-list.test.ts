// @vitest-environment jsdom
import { HydrationBoundary, QueryClientProvider, dehydrate } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { TFunction } from "i18next";
import { ReadonlyURLSearchParams, useSearchParams } from "next/navigation";
import { type ReactNode, createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Session } from "@formbricks/types/auth";
import type { TWorkspaceConfigChannel } from "@formbricks/types/workspace";
import { getV3SurveyListPage } from "@/app/api/v3/surveys/lib/operations";
import { resolveV3SurveyVisibilityContext } from "@/app/api/v3/surveys/visibility-context";
import { makeQueryClient } from "@/modules/api/lib/query-client";
import { useSurveyListFilters } from "@/modules/survey/list/hooks/use-survey-list-filters";
import { useSurveys } from "@/modules/survey/list/hooks/use-surveys";
import { prefetchSurveyList } from "./prefetch-survey-list";
import { getSurveyFilterProperties } from "./table-filters";

vi.mock("@/app/api/v3/surveys/lib/operations", () => ({ getV3SurveyListPage: vi.fn() }));
vi.mock("@/app/api/v3/surveys/visibility-context", () => ({ resolveV3SurveyVisibilityContext: vi.fn() }));
// The serializer's own tests cover its output; here a list record already has the list item's shape.
vi.mock("@/app/api/v3/surveys/serializers", () => ({
  serializeV3SurveyListItem: (survey: unknown) => survey,
}));

const WORKSPACE_ID = "clseedworkspace000000000";
const ORGANIZATION_ID = "clseedorganization000000";
const LIMIT = 12;
const t = ((key: string) => key) as unknown as TFunction;
const session = { user: { id: "user_1" }, expires: "2099-01-01T00:00:00.000Z" } as unknown as Session;
const visibilityContext = { actorContext: { kind: "user", enforced: false } };

const survey = {
  id: "survey_1",
  name: "Prefetched survey",
  workspaceId: WORKSPACE_ID,
  type: "link",
  status: "inProgress",
  createdAt: new Date("2026-04-15T10:00:00.000Z"),
  updatedAt: new Date("2026-04-16T10:00:00.000Z"),
  publishOn: null,
  archivedAt: null,
  responseCount: 3,
  completedResponseCount: 2,
  creator: { name: "Alice" },
  visibility: "workspace",
  owner: { name: "Alice" },
  access: { via: "workspace", canManageVisibility: false },
};

type TContext = { channel: TWorkspaceConfigChannel; isVisibilityEnabled: boolean };
const DEFAULT_CONTEXT: TContext = { channel: null, isVisibilityEnabled: true };

/**
 * The server half (prefetch, dehydrate) and the client half (hydrate, `useSurveyListFilters` reading the
 * same URL, `useSurveys`) as the page wires them, each building its own filter properties. The client must
 * read the prefetched page from the cache on its first render and send no request of its own.
 */
const renderListAfterPrefetch = async (query: string, { channel, isVisibilityEnabled } = DEFAULT_CONTEXT) => {
  vi.mocked(useSearchParams).mockReturnValue(new ReadonlyURLSearchParams(new URLSearchParams(query)));
  const serverClient = makeQueryClient();
  await prefetchSurveyList({
    queryClient: serverClient,
    workspaceId: WORKSPACE_ID,
    organizationId: ORGANIZATION_ID,
    limit: LIMIT,
    searchParams: new URLSearchParams(query),
    urlContext: { properties: getSurveyFilterProperties(t, { channel, isVisibilityEnabled }), channel },
    session,
  });
  const state = dehydrate(serverClient);

  // As the /surveys layout mounts it: refetch on mount, except where a query sets its own window.
  const browserClient = makeQueryClient({ staleTime: 0 });
  const wrapper = ({ children }: { readonly children: ReactNode }) =>
    createElement(
      QueryClientProvider,
      { client: browserClient },
      createElement(HydrationBoundary, { state }, children)
    );

  return renderHook(
    () => {
      const { listFilters, queryFilters } = useSurveyListFilters({
        properties: getSurveyFilterProperties(t, { channel, isVisibilityEnabled }),
        channel,
      });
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

const requestedQuery = () => vi.mocked(getV3SurveyListPage).mock.calls[0][0].query;

describe("prefetchSurveyList", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    vi.mocked(resolveV3SurveyVisibilityContext).mockResolvedValue(visibilityContext as never);
    vi.mocked(getV3SurveyListPage).mockResolvedValue({
      surveys: [survey],
      meta: { limit: LIMIT, nextCursor: null, totalCount: 1, workspaceSurveyCount: 4 },
    } as never);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  test("the client reads the prefetched first page with no request of its own", async () => {
    const { result } = await renderListAfterPrefetch("");

    expect(result.current.surveys.map(({ id }) => id)).toEqual(["survey_1"]);
    expect(result.current.workspaceSurveyCount).toBe(4);
    expect(result.current.isLoading).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(resolveV3SurveyVisibilityContext).toHaveBeenCalledWith(session, ORGANIZATION_ID);
    expect(getV3SurveyListPage).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        authentication: session,
        actorContext: visibilityContext.actorContext,
      })
    );
    expect(requestedQuery()).toMatchObject({
      limit: LIMIT,
      cursor: null,
      includeTotalCount: true,
      view: "summary",
    });
  });

  test("filters, search and sort in the URL shape the prefetched page and land under the client's key", async () => {
    const { result } = await renderListAfterPrefetch(
      "filter[status][in]=inProgress&filter[status][in]=paused&search=%20nps%20&sortBy=name"
    );

    expect(requestedQuery()).toMatchObject({
      sortBy: "name",
      filterCriteria: { name: "nps", status: ["inProgress", "paused"] },
    });
    expect(result.current.surveys).toHaveLength(1);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test("a type filter in a link-only workspace, which offers none, is dropped on both sides", async () => {
    const { result } = await renderListAfterPrefetch("filter[type][in]=app", {
      channel: "link",
      isVisibilityEnabled: true,
    });

    expect(requestedQuery().filterCriteria?.type).toBeUndefined();
    expect(result.current.surveys).toHaveLength(1);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test("a visibility filter while restricted surveys are off is dropped on both sides", async () => {
    const { result } = await renderListAfterPrefetch("filter[visibility][in]=restricted", {
      channel: null,
      isVisibilityEnabled: false,
    });

    expect(requestedQuery().visibilityFilter).toEqual({});
    expect(result.current.surveys).toHaveLength(1);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test("a sort the list does not offer falls back to the default on both sides", async () => {
    const { result } = await renderListAfterPrefetch("sortBy=nonsense");

    expect(requestedQuery().sortBy).toBe("relevance");
    expect(result.current.surveys).toHaveLength(1);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test("filters that can match nothing prefetch nothing, as the client asks nothing", async () => {
    await renderListAfterPrefetch("filter[status][equals]=draft&filter[status][notEquals]=draft");

    expect(getV3SurveyListPage).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test("a failed prefetch stays out of the cache, so the client fetches the page itself", async () => {
    vi.mocked(getV3SurveyListPage).mockRejectedValue(new Error("database unavailable"));
    vi.mocked(global.fetch).mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [{ ...survey, createdAt: "2026-04-15T10:00:00.000Z", updatedAt: "2026-04-16T10:00:00.000Z" }],
          meta: { limit: LIMIT, nextCursor: null, totalCount: 1, workspaceSurveyCount: 4 },
        }),
        { status: 200 }
      )
    );

    const { result } = await renderListAfterPrefetch("");

    expect(result.current.isLoading).toBe(true);
    await vi.waitFor(() => expect(result.current.surveys).toHaveLength(1));
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
});
