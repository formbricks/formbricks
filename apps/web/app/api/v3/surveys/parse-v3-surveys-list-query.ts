/**
 * Validates GET /api/v3/surveys query string and builds {@link TSurveyFilterCriteria} for list/count.
 * Keeps HTTP parsing separate from the route handler and shared survey list service.
 */
import { z } from "zod";
import { ZId } from "@formbricks/types/common";
import {
  type TSurveyFilterCriteria,
  ZSurveyFilters,
  ZSurveyStatus,
  ZSurveyType,
  ZSurveyVisibility,
} from "@formbricks/types/surveys/types";
import { readTrimmedQueryParam } from "@/app/api/v3/lib/query-params";
import type { TSurveyVisibilityFilter } from "@/lib/survey/visibility/predicate";
import { zPostgresText } from "@/lib/utils/postgres-text";
import {
  type TSurveyListPageCursor,
  type TSurveyListSort,
  decodeSurveyListPageCursor,
  normalizeSurveyListSort,
} from "@/modules/survey/list/lib/survey-page";

const V3_SURVEYS_DEFAULT_LIMIT = 20;
const V3_SURVEYS_MAX_LIMIT = 250;
/**
 * ENG-6861: a full survey document (blocks in every language, plus up to 20 KB of custom CSS source) can
 * run to hundreds of KB, so `view=full` pages are capped far below the summary limit to bound the response.
 */
const V3_SURVEYS_FULL_VIEW_MAX_LIMIT = 50;

const FILTER_NAME_CONTAINS_QUERY_PARAM = "filter[name][contains]" as const;
const FILTER_STATUS_IN_QUERY_PARAM = "filter[status][in]" as const;
const FILTER_TYPE_IN_QUERY_PARAM = "filter[type][in]" as const;
const FILTER_VISIBILITY_IN_QUERY_PARAM = "filter[visibility][in]" as const;
const FILTER_OWNER_IN_QUERY_PARAM = "filter[owner][in]" as const;
const FILTER_SINGLE_USE_EQ_QUERY_PARAM = "filter[singleUse][eq]" as const;
const FILTER_PIN_PROTECTED_EQ_QUERY_PARAM = "filter[pinProtected][eq]" as const;

const SUPPORTED_QUERY_PARAMS = [
  "workspaceId",
  "limit",
  "cursor",
  "includeTotalCount",
  FILTER_NAME_CONTAINS_QUERY_PARAM,
  FILTER_STATUS_IN_QUERY_PARAM,
  FILTER_TYPE_IN_QUERY_PARAM,
  FILTER_VISIBILITY_IN_QUERY_PARAM,
  FILTER_OWNER_IN_QUERY_PARAM,
  FILTER_SINGLE_USE_EQ_QUERY_PARAM,
  FILTER_PIN_PROTECTED_EQ_QUERY_PARAM,
  "sortBy",
  "view",
] as const;
const SUPPORTED_QUERY_PARAM_SET = new Set<string>(SUPPORTED_QUERY_PARAMS);

type InvalidParam = { name: string; reason: string };

/** Collect repeated query keys and comma-separated values for operator-style filters. */
export function collectMultiValueQueryParam(searchParams: URLSearchParams, key: string): string[] {
  const acc: string[] = [];
  for (const raw of searchParams.getAll(key)) {
    for (const part of raw.split(",")) {
      const t = part.trim();
      if (t) acc.push(t);
    }
  }
  return [...new Set(acc)];
}

/** A `true` / `false` query value; anything else is a 400. */
const zQueryBoolean = z
  .enum(["true", "false"])
  .transform((value) => value === "true")
  .optional();

const ZV3SurveysListView = z.enum(["summary", "full"]);
export type TV3SurveysListView = z.infer<typeof ZV3SurveysListView>;

const ZV3SurveysListQuery = z.object({
  workspaceId: ZId,
  limit: z.coerce.number().int().min(1).max(V3_SURVEYS_MAX_LIMIT).default(V3_SURVEYS_DEFAULT_LIMIT),
  cursor: z.string().min(1).optional(),
  includeTotalCount: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => value !== "false")
    .default(true),
  [FILTER_NAME_CONTAINS_QUERY_PARAM]: zPostgresText()
    .max(512)
    .optional()
    .transform((s) => (s === undefined || s.trim() === "" ? undefined : s.trim())),
  // "archived" is a pseudo-status accepted only by the list filter; it is translated
  // into an archivedAt filter (see buildFilterCriteria) rather than a real status match.
  [FILTER_STATUS_IN_QUERY_PARAM]: z.array(z.union([ZSurveyStatus, z.literal("archived")])).optional(),
  [FILTER_TYPE_IN_QUERY_PARAM]: z.array(ZSurveyType).optional(),
  // ENG-3282 (contract §6): relative to the caller; API keys sending `owner` get 400 in the operation.
  [FILTER_VISIBILITY_IN_QUERY_PARAM]: z.array(ZSurveyVisibility).optional(),
  [FILTER_OWNER_IN_QUERY_PARAM]: z.array(z.enum(["me", "others"])).optional(),
  [FILTER_SINGLE_USE_EQ_QUERY_PARAM]: zQueryBoolean,
  [FILTER_PIN_PROTECTED_EQ_QUERY_PARAM]: zQueryBoolean,
  sortBy: ZSurveyFilters.shape.sortBy.optional(),
  view: ZV3SurveysListView.default("summary"),
});

export type TV3SurveysListQuery = z.infer<typeof ZV3SurveysListQuery>;

export type TV3SurveysListQueryParseResult =
  | {
      ok: true;
      workspaceId: string;
      limit: number;
      cursor: TSurveyListPageCursor | null;
      includeTotalCount: boolean;
      sortBy: TSurveyListSort;
      view: TV3SurveysListView;
      filterCriteria: TSurveyFilterCriteria | undefined;
      visibilityFilter: TSurveyVisibilityFilter;
    }
  | { ok: false; invalid_params: InvalidParam[] };

function getUnsupportedQueryParams(searchParams: URLSearchParams): InvalidParam[] {
  const unsupportedParams = [
    ...new Set(Array.from(searchParams.keys()).filter((key) => !SUPPORTED_QUERY_PARAM_SET.has(key))),
  ];

  return unsupportedParams.map((name) => ({
    name,
    reason: `Unsupported query parameter. Use only ${SUPPORTED_QUERY_PARAMS.join(", ")}.`,
  }));
}

/** ENG-6861: `view=full` pages are capped below the summary limit; above it is a 400, not a silent clamp. */
function getFullViewLimitIssue(q: TV3SurveysListQuery): InvalidParam | null {
  if (q.view !== "full" || q.limit <= V3_SURVEYS_FULL_VIEW_MAX_LIMIT) return null;
  return {
    name: "limit",
    reason: `With view=full, limit must be at most ${V3_SURVEYS_FULL_VIEW_MAX_LIMIT}.`,
  };
}

function buildFilterCriteria(q: TV3SurveysListQuery): TSurveyFilterCriteria | undefined {
  const f: TSurveyFilterCriteria = {};
  if (q[FILTER_NAME_CONTAINS_QUERY_PARAM]) f.name = q[FILTER_NAME_CONTAINS_QUERY_PARAM];
  const statusValues = q[FILTER_STATUS_IN_QUERY_PARAM] ?? [];
  // Split the "archived" pseudo-status out from real statuses.
  const realStatuses = statusValues.filter(
    (status): status is z.infer<typeof ZSurveyStatus> => status !== "archived"
  );
  if (realStatuses.length) f.status = realStatuses;
  if (statusValues.includes("archived")) f.includeArchived = true;
  if (q[FILTER_TYPE_IN_QUERY_PARAM]?.length) f.type = q[FILTER_TYPE_IN_QUERY_PARAM];
  if (q[FILTER_SINGLE_USE_EQ_QUERY_PARAM] !== undefined) f.singleUse = q[FILTER_SINGLE_USE_EQ_QUERY_PARAM];
  if (q[FILTER_PIN_PROTECTED_EQ_QUERY_PARAM] !== undefined) {
    f.pinProtected = q[FILTER_PIN_PROTECTED_EQ_QUERY_PARAM];
  }
  return Object.keys(f).length > 0 ? f : undefined;
}

export function parseV3SurveysListQuery(searchParams: URLSearchParams): TV3SurveysListQueryParseResult {
  const unsupportedQueryParams = getUnsupportedQueryParams(searchParams);
  if (unsupportedQueryParams.length > 0) {
    return {
      ok: false,
      invalid_params: unsupportedQueryParams,
    };
  }

  const statusVals = collectMultiValueQueryParam(searchParams, FILTER_STATUS_IN_QUERY_PARAM);
  const typeVals = collectMultiValueQueryParam(searchParams, FILTER_TYPE_IN_QUERY_PARAM);
  const visibilityVals = collectMultiValueQueryParam(searchParams, FILTER_VISIBILITY_IN_QUERY_PARAM);
  const ownerVals = collectMultiValueQueryParam(searchParams, FILTER_OWNER_IN_QUERY_PARAM);

  const raw = {
    workspaceId: searchParams.get("workspaceId"),
    limit: searchParams.get("limit") ?? undefined,
    cursor: readTrimmedQueryParam(searchParams, "cursor"),
    includeTotalCount: readTrimmedQueryParam(searchParams, "includeTotalCount"),
    [FILTER_NAME_CONTAINS_QUERY_PARAM]: searchParams.get(FILTER_NAME_CONTAINS_QUERY_PARAM) ?? undefined,
    [FILTER_STATUS_IN_QUERY_PARAM]: statusVals.length > 0 ? statusVals : undefined,
    [FILTER_TYPE_IN_QUERY_PARAM]: typeVals.length > 0 ? typeVals : undefined,
    [FILTER_VISIBILITY_IN_QUERY_PARAM]: visibilityVals.length > 0 ? visibilityVals : undefined,
    [FILTER_OWNER_IN_QUERY_PARAM]: ownerVals.length > 0 ? ownerVals : undefined,
    [FILTER_SINGLE_USE_EQ_QUERY_PARAM]: readTrimmedQueryParam(searchParams, FILTER_SINGLE_USE_EQ_QUERY_PARAM),
    [FILTER_PIN_PROTECTED_EQ_QUERY_PARAM]: readTrimmedQueryParam(
      searchParams,
      FILTER_PIN_PROTECTED_EQ_QUERY_PARAM
    ),
    sortBy: readTrimmedQueryParam(searchParams, "sortBy"),
    view: readTrimmedQueryParam(searchParams, "view"),
  };

  const result = ZV3SurveysListQuery.safeParse(raw);
  if (!result.success) {
    return {
      ok: false,
      invalid_params: result.error.issues.map((issue) => ({
        name: issue.path.join(".") || "query",
        reason: issue.message,
      })),
    };
  }

  const q = result.data;
  const fullViewLimitIssue = getFullViewLimitIssue(q);
  if (fullViewLimitIssue) {
    return { ok: false, invalid_params: [fullViewLimitIssue] };
  }

  const sortBy = normalizeSurveyListSort(q.sortBy);
  let cursor: TSurveyListPageCursor | null = null;

  if (q.cursor) {
    try {
      cursor = decodeSurveyListPageCursor(q.cursor, sortBy);
    } catch (error) {
      return {
        ok: false,
        invalid_params: [
          {
            name: "cursor",
            reason: error instanceof Error ? error.message : "The cursor is invalid.",
          },
        ],
      };
    }
  }

  return {
    ok: true,
    workspaceId: q.workspaceId,
    limit: q.limit,
    cursor,
    includeTotalCount: q.includeTotalCount,
    sortBy,
    view: q.view,
    filterCriteria: buildFilterCriteria(q),
    visibilityFilter: {
      ...(q[FILTER_VISIBILITY_IN_QUERY_PARAM] && { visibility: q[FILTER_VISIBILITY_IN_QUERY_PARAM] }),
      ...(q[FILTER_OWNER_IN_QUERY_PARAM] && { owner: q[FILTER_OWNER_IN_QUERY_PARAM] }),
    },
  };
}
