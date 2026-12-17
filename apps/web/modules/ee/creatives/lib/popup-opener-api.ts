import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { readCreativesApiData, requestCreativesApi } from "./creatives-api-client";
import type { TCreativeDisplayState } from "./display-status";
import { ACTIVE_CREATIVES_LIMIT, type TCreativeListItem } from "./list-api";

/**
 * The editor's reads for creatives that open a Pop-up, through `GET /api/v3/creatives`: the On click
 * picker searches the workspace's Pop-ups by name (archived ones are left out by default), and a
 * Pop-up's Settings tab lists the creatives that open it (`popupId`).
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
 * The creatives that open `popupId`, by name; archived ones are left out. One page of 250 is far more
 * than a Pop-up is opened by, and the tab only names them.
 */
export const popupOpenersQuery = ({
  workspaceId,
  popupId,
}: Readonly<{ workspaceId: string; popupId: string }>) =>
  queryOptions({
    queryKey: popupOpenerKeys.openers(popupId),
    queryFn: async ({ signal }): Promise<TPopupOpener[]> => {
      const query = new URLSearchParams({
        workspaceId,
        popupId,
        limit: String(ACTIVE_CREATIVES_LIMIT),
        sortBy: "name",
      });
      const items = await readCreativesApiData<TCreativeListItem[]>(
        await requestCreativesApi({ query, signal })
      );
      return items.map((item) => ({ id: item.id, name: item.name, type: item.type, state: toState(item) }));
    },
  });
