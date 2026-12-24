import { type QueryClient, keepPreviousData, queryOptions } from "@tanstack/react-query";
import { readCreativesApiData, requestCreativesApi } from "./creatives-api-client";
import type { TCreativeDisplayState, TCreativeDisplayStatus } from "./display-status";
import { getCreative } from "./editor-api";
import { ACTIVE_CREATIVES_LIMIT, type TCreativeListItem, type TCreativeListPage } from "./list-api";

/**
 * The editor's reads for creatives that open a Pop-up, through `GET /api/v3/creatives`: the On click
 * picker searches the workspace's Pop-ups by name (archived ones are left out by default), a Pop-up's
 * Settings tab and takedown confirmation list the creatives that open it (`popupId`), and an opener's Save
 * reads the status of the Pop-ups it opens (`GET /api/v3/creatives/{id}`).
 */

/** One page of Pop-ups: enough to scan, and the search finds the rest. */
export const POPUP_OPTIONS_PAGE_SIZE = 50;

/** A Pop-up the On click picker offers, with where it stands. */
export interface TPopupOption {
  id: string;
  name: string;
  state: TCreativeDisplayState;
}

/** A creative that opens a Pop-up, as its Settings tab names it. */
export interface TPopupOpener {
  id: string;
  name: string;
  type: TCreativeListItem["type"];
  state: TCreativeDisplayState;
}

export const popupOpenerKeys = {
  all: ["creatives", "popupOpeners"] as const,
  options: (workspaceId: string, search: string) =>
    [...popupOpenerKeys.all, workspaceId, "options", search] as const,
  openers: (popupId: string) => [...popupOpenerKeys.all, "openers", popupId] as const,
  status: (popupId: string) => [...popupOpenerKeys.all, "status", popupId] as const,
};

const toState = ({ displayStatus, displayStatusReason }: TCreativeListItem): TCreativeDisplayState => ({
  status: displayStatus,
  reason: displayStatusReason,
});

export const buildPopupOptionsQuery = (workspaceId: string, search: string): URLSearchParams => {
  const query = new URLSearchParams({
    workspaceId,
    limit: String(POPUP_OPTIONS_PAGE_SIZE),
    "filter[type][in]": "popup",
    sortBy: "name",
  });
  if (search) query.set("filter[name][contains]", search);
  return query;
};

export const popupOptionsQuery = ({
  workspaceId,
  search,
}: Readonly<{ workspaceId: string; search: string }>) =>
  queryOptions({
    queryKey: popupOpenerKeys.options(workspaceId, search),
    queryFn: async ({ signal }): Promise<TPopupOption[]> => {
      const items = await readCreativesApiData<TCreativeListItem[]>(
        await requestCreativesApi({ query: buildPopupOptionsQuery(workspaceId, search), signal })
      );
      return items.map((item) => ({ id: item.id, name: item.name, state: toState(item) }));
    },
    // The last results stay listed while the next search loads, so the list doesn't flash empty.
    placeholderData: keepPreviousData,
  });

/**
 * The most pages of openers one read follows: 40 × 250 = 10 000 creatives opening one Pop-up, the ceiling
 * the survey side keeps for a survey's (`MAX_LINKED_CREATIVE_PAGES`). A Pop-up opened by more makes the
 * read fail rather than return some of them: a takedown names every creative it affects.
 */
export const MAX_POPUP_OPENER_PAGES = 40;

/** The creatives that open `popupId`, by name, every page; archived ones are left out. */
export const listPopupOpeners = async ({
  workspaceId,
  popupId,
  signal,
}: {
  workspaceId: string;
  popupId: string;
  signal?: AbortSignal;
}): Promise<TPopupOpener[]> => {
  const openers: TPopupOpener[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_POPUP_OPENER_PAGES; page++) {
    const query = new URLSearchParams({
      workspaceId,
      popupId,
      limit: String(ACTIVE_CREATIVES_LIMIT),
      sortBy: "name",
    });
    if (cursor) query.set("cursor", cursor);
    const { data, meta } = (await (await requestCreativesApi({ query, signal })).json()) as TCreativeListPage;
    openers.push(
      ...data.map((item) => ({ id: item.id, name: item.name, type: item.type, state: toState(item) }))
    );
    if (!meta.nextCursor) return openers;
    cursor = meta.nextCursor;
  }
  throw new Error(
    `Pop-up ${popupId} is opened by more than ${MAX_POPUP_OPENER_PAGES * ACTIVE_CREATIVES_LIMIT} creatives`
  );
};

export const popupOpenersQuery = ({
  workspaceId,
  popupId,
}: Readonly<{ workspaceId: string; popupId: string }>) =>
  queryOptions({
    queryKey: popupOpenerKeys.openers(popupId),
    queryFn: ({ signal }) => listPopupOpeners({ workspaceId, popupId, signal }),
  });

/**
 * The derived statuses of the Pop-ups a Save may leave an opener opening, read fresh at Save
 * (`GET /api/v3/creatives/{id}`): one may have started or stopped since the editor loaded or picked it. A
 * failed read rejects: the caller stops the Save rather than decide on a status it can't confirm.
 */
export const readPopupStatuses = async (
  client: QueryClient,
  popupIds: readonly string[]
): Promise<Map<string, TCreativeDisplayStatus>> => {
  const ids = [...new Set(popupIds)];
  const reads = await Promise.allSettled(
    ids.map((popupId) =>
      client.fetchQuery({
        queryKey: popupOpenerKeys.status(popupId),
        queryFn: async ({ signal }) => (await getCreative(popupId, signal)).displayStatus,
        staleTime: 0,
      })
    )
  );
  // Every status read fresh, or none: a stale one can let a Save take the opener live.
  const failed = reads.find((read): read is PromiseRejectedResult => read.status === "rejected");
  if (failed) throw failed.reason;
  const statuses = new Map<string, TCreativeDisplayStatus>();
  reads.forEach((read, index) => {
    if (read.status === "fulfilled") statuses.set(ids[index], read.value);
  });
  return statuses;
};
