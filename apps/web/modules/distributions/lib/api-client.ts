import type {
  CreateDistributionRequestZodType,
  DistributionZodType,
  PatchDistributionRequestZodType,
} from "@formbricks/api-v3-schemas";
import type { TStatsRange } from "@/lib/stats-range";
import {
  type TApiListPage,
  buildApiUrl,
  getApiData,
  getApiPage,
  sendApiRequest,
} from "@/modules/api/lib/internal-api-client";
import { DISTRIBUTIONS_LIST_MAX_LIMIT } from "./limits";
import type { TDistributionRangeStatsResponse } from "./stats-math";

// The Distributions tab's calls to `/api/v3/surveys/{surveyId}/distributions` and its query keys.

export type TDistribution = DistributionZodType;

export type TDistributionStatusMove = "pause" | "resume" | "archive" | "unarchive";

export const distributionKeys = {
  all: ["distributions"] as const,
  lists: (surveyId: string) => [...distributionKeys.all, "list", surveyId] as const,
  list: (surveyId: string, showArchived: boolean) =>
    [...distributionKeys.lists(surveyId), { showArchived }] as const,
  surveyLink: (surveyId: string) => [...distributionKeys.lists(surveyId), "survey-link"] as const,
  details: (surveyId: string) => [...distributionKeys.all, "detail", surveyId] as const,
  detail: (surveyId: string, distributionId: string) =>
    [...distributionKeys.details(surveyId), distributionId] as const,
  /** Keyed by the UTC days, so a range that rolls into a new day is a new query. */
  stats: (surveyId: string, distributionId: string, range: TStatsRange) =>
    [...distributionKeys.all, "stats", surveyId, distributionId, range] as const,
  responseShares: (surveyId: string) => [...distributionKeys.all, "response-shares", surveyId] as const,
};

const basePath = (surveyId: string) => `/api/v3/surveys/${encodeURIComponent(surveyId)}/distributions`;

const itemPath = (surveyId: string, distributionId: string) =>
  `${basePath(surveyId)}/${encodeURIComponent(distributionId)}`;

export const buildDistributionListUrl = ({
  surveyId,
  showArchived,
  cursor,
  limit = DISTRIBUTIONS_LIST_MAX_LIMIT,
}: {
  surveyId: string;
  showArchived: boolean;
  cursor?: string | null;
  limit?: number;
}): string => {
  // The API's page-size ceiling by default: a survey rarely has more, so the tab mostly reads one page.
  const params = new URLSearchParams({ limit: String(limit) });
  if (!showArchived) {
    for (const status of ["draft", "active", "paused"] as const) params.append("filter[status][in]", status);
  }
  if (cursor) params.set("cursor", cursor);
  return `${basePath(surveyId)}?${params.toString()}`;
};

export const listDistributions = (input: {
  surveyId: string;
  showArchived: boolean;
  cursor?: string | null;
  limit?: number;
  signal?: AbortSignal;
}): Promise<TApiListPage<TDistribution>> =>
  getApiPage<TDistribution>(buildDistributionListUrl(input), { signal: input.signal });

export const getDistribution = ({
  surveyId,
  distributionId,
  signal,
}: {
  surveyId: string;
  distributionId: string;
  signal?: AbortSignal;
}): Promise<TDistribution> => getApiData<TDistribution>(itemPath(surveyId, distributionId), { signal });

export const moveDistribution = ({
  surveyId,
  distributionId,
  move,
}: {
  surveyId: string;
  distributionId: string;
  move: TDistributionStatusMove;
}): Promise<TDistribution> =>
  sendApiRequest<TDistribution>(`${itemPath(surveyId, distributionId)}/${move}`, { method: "POST" });

export const renameDistribution = ({
  surveyId,
  distributionId,
  name,
}: {
  surveyId: string;
  distributionId: string;
  name: string;
}): Promise<TDistribution> =>
  sendApiRequest<TDistribution>(itemPath(surveyId, distributionId), { method: "PATCH", body: { name } });

export const deleteDistribution = ({
  surveyId,
  distributionId,
}: {
  surveyId: string;
  distributionId: string;
}): Promise<void> => sendApiRequest<void>(itemPath(surveyId, distributionId), { method: "DELETE" });

/** A new distribution starts as a Draft. */
export const createDistribution = ({
  surveyId,
  body,
}: {
  surveyId: string;
  body: CreateDistributionRequestZodType;
}): Promise<TDistribution> => sendApiRequest<TDistribution>(basePath(surveyId), { method: "POST", body });

export const updateDistribution = ({
  surveyId,
  distributionId,
  patch,
}: {
  surveyId: string;
  distributionId: string;
  patch: PatchDistributionRequestZodType;
}): Promise<TDistribution> =>
  sendApiRequest<TDistribution>(itemPath(surveyId, distributionId), { method: "PATCH", body: patch });

/** Takes a Draft live: its link starts taking responses. */
export const publishDistribution = ({
  surveyId,
  distributionId,
}: {
  surveyId: string;
  distributionId: string;
}): Promise<TDistribution> =>
  sendApiRequest<TDistribution>(`${itemPath(surveyId, distributionId)}/publish`, { method: "POST" });

// The numbers the v3 API leaves out, from `/api/internal`: a distribution's days and the list's shares.

const internalPath = (surveyId: string) =>
  `/api/internal/surveys/${encodeURIComponent(surveyId)}/distributions`;

export const getDistributionRangeStats = ({
  surveyId,
  distributionId,
  range,
  signal,
}: {
  surveyId: string;
  distributionId: string;
  range: TStatsRange;
  signal?: AbortSignal;
}): Promise<TDistributionRangeStatsResponse> =>
  getApiData<TDistributionRangeStatsResponse>(
    buildApiUrl(`${internalPath(surveyId)}/${encodeURIComponent(distributionId)}/stats`, {
      from: range.from,
      to: range.to,
    }),
    { signal }
  );

export const getDistributionResponseShares = ({
  surveyId,
  signal,
}: {
  surveyId: string;
  signal?: AbortSignal;
}): Promise<{ distributionId: string; share: number }[]> =>
  getApiData(`${internalPath(surveyId)}/response-shares`, { signal });
