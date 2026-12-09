import type { TOutboundSurvey } from "@/modules/survey/visibility/lib/outbound";

/**
 * The workflow survey pickers' reads (the Response completed trigger and the Create invite step): a search
 * by name on the server, one page at a time, instead of every survey of the workspace up front. Built like
 * the Creatives editor's survey picker (`destination-survey-api.ts`), on the same `GET /api/v3/surveys`.
 */

/** One page of results: enough to scan, and the search finds the rest. */
export const WORKFLOW_SURVEY_SEARCH_PAGE_SIZE = 50;

export interface TWorkflowSurveyOption extends TOutboundSurvey {
  id: string;
  name: string;
  type: string;
}

/**
 * The list request: surveys whose name contains `search` (any survey when empty), link surveys only when
 * `linkOnly` (a Create invite step), archived ones left out as the list does by default, the best matches
 * and running surveys first.
 */
export const buildWorkflowSurveySearchQuery = ({
  workspaceId,
  search,
  linkOnly,
}: Readonly<{ workspaceId: string; search: string; linkOnly: boolean }>): URLSearchParams => {
  const query = new URLSearchParams({
    workspaceId,
    limit: String(WORKFLOW_SURVEY_SEARCH_PAGE_SIZE),
    includeTotalCount: "false",
    sortBy: "relevance",
  });
  if (linkOnly) query.set("filter[type][in]", "link");
  if (search) query.set("filter[name][contains]", search);
  return query;
};

/** A survey of the list or of `GET /api/v3/surveys/{id}` as a picker option; null for a malformed row. */
export const toWorkflowSurveyOption = (survey: unknown): TWorkflowSurveyOption | null => {
  const { id, name, type, visibility } = (survey ?? {}) as Record<string, unknown>;
  if (typeof id !== "string" || !id) return null;
  return {
    id,
    name: typeof name === "string" && name ? name : id,
    type: typeof type === "string" ? type : "",
    visibility: visibility === "restricted" || visibility === "workspace" ? visibility : null,
  };
};

/**
 * The picker's options: the picked survey first, then the search results without it. The combobox shows
 * its value by finding it among the options, so the picked survey stays listed whatever the search returns.
 */
export const withPickedSurvey = (
  results: readonly TWorkflowSurveyOption[],
  picked: TWorkflowSurveyOption | null
): TWorkflowSurveyOption[] =>
  picked ? [picked, ...results.filter((survey) => survey.id !== picked.id)] : [...results];
