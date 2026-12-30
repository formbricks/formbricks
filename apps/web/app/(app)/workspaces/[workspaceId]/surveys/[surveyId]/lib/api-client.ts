import type { TResponseFilterOptionsResource } from "@/app/api/internal/response-filter-options/serializers";
import type { TResponseFilterValuesResource } from "@/app/api/internal/surveys/[surveyId]/responses/filter-values/serializers";
import { buildApiUrl, getApiData } from "@/modules/api/lib/internal-api-client";

/** The survey Responses and Summary pages' calls for their filter. Every failure is a `V3ApiError`. */

const FILTER_OPTIONS_PATH = "/api/internal/response-filter-options";

/** The tags, quotas, distributions and attribute keys the survey's filter offers. */
export const getResponseFilterOptions = (surveyId: string, { signal }: { signal?: AbortSignal } = {}) =>
  getApiData<TResponseFilterOptionsResource>(buildApiUrl(FILTER_OPTIONS_PATH, { surveyId }), { signal });

/**
 * One page of the values the survey's responses hold for one filter property (`attribute.plan`,
 * `meta.country`, …), matching `search` when given. The server's default page size applies.
 */
export const getResponseFilterValues = (
  surveyId: string,
  { property, search }: { property: string; search?: string },
  { signal }: { signal?: AbortSignal } = {}
) =>
  getApiData<TResponseFilterValuesResource>(
    buildApiUrl(`/api/internal/surveys/${encodeURIComponent(surveyId)}/responses/filter-values`, {
      property,
      search: search === "" ? undefined : search,
    }),
    { signal }
  );
