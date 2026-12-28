import { z } from "zod";
import { zGetSurveyInvitesV3Query, zSurveyInviteStatus } from "@formbricks/api-v3-schemas";
import {
  CREATED_AT_GT,
  CREATED_AT_GTE,
  CREATED_AT_LT,
  CREATED_AT_LTE,
  createdAtRangeIssues,
} from "@/app/api/v3/lib/created-at-range";
import { computeFilterFingerprint, decodeKeysetCursor } from "@/app/api/v3/lib/keyset-cursor";
import { readTrimmedQueryParam } from "@/app/api/v3/lib/query-params";
import type { InvalidParam } from "@/app/api/v3/lib/response";
import { collectMultiValueQueryParam } from "@/app/api/v3/surveys/parse-v3-surveys-list-query";
import { zPostgresText } from "@/lib/utils/postgres-text";
import {
  SURVEY_INVITES_EXTERNAL_REFERENCE_FILTER_MAX,
  SURVEY_INVITES_LIST_DEFAULT_LIMIT,
  SURVEY_INVITES_LIST_MAX_LIMIT,
} from "@/modules/survey-invites/lib/limits";
import type { TSurveyInviteListFilter } from "@/modules/survey-invites/lib/list";

/**
 * `GET /api/v3/surveys/{surveyId}/invites` query parsing. A query arrives as strings, some repeated, which
 * the generated typed schema can't read; this parser does that and reuses the generated enums, so the
 * accepted values still come from the contract. The cursor is the shared keyset token (creation time and
 * id), bound to the sort and a fingerprint of the filters.
 *
 * `filter[externalReference][in]` is read from repeated keys only, never split on commas: a reference is
 * an exact value and may contain one.
 */

/** The collection this endpoint's cursors belong to, so another collection's token can't validate. */
export const SURVEY_INVITES_CURSOR_KIND = "survey-invites";

const STATUS_IN = "filter[status][in]";
const EXTERNAL_REFERENCE_IN = "filter[externalReference][in]";

const SUPPORTED_PARAMS = new Set<string>(Object.keys(zGetSurveyInvitesV3Query.shape));

const ZDateBound = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

const ZRawQuery = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(SURVEY_INVITES_LIST_MAX_LIMIT)
    .default(SURVEY_INVITES_LIST_DEFAULT_LIMIT),
  cursor: z.string().min(1).optional(),
  [STATUS_IN]: z.array(zSurveyInviteStatus).min(1).optional(),
  [EXTERNAL_REFERENCE_IN]: z.array(zPostgresText().min(1)).min(1).optional(),
  distributionId: z.cuid2().optional(),
  contactId: z.cuid2().optional(),
  workflowId: z.cuid2().optional(),
  [CREATED_AT_GTE]: ZDateBound.optional(),
  [CREATED_AT_GT]: ZDateBound.optional(),
  [CREATED_AT_LTE]: ZDateBound.optional(),
  [CREATED_AT_LT]: ZDateBound.optional(),
  sortBy: z.enum(["-createdAt", "createdAt"]).default("-createdAt"),
  includeTotalCount: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .default(false),
});

export type TV3SurveyInvitesListQuery = {
  filter: TSurveyInviteListFilter;
  limit: number;
  sortBy: "-createdAt" | "createdAt";
  after: { createdAt: Date; id: string } | null;
  includeTotalCount: boolean;
  fingerprint: string;
};

export type TV3SurveyInvitesListQueryResult =
  | { ok: true; query: TV3SurveyInvitesListQuery }
  /** `status` 422 for a limit, 400 for anything malformed. */
  | { ok: false; status: 400 | 422; invalidParams: InvalidParam[] };

export const parseV3SurveyInvitesListQuery = (
  surveyId: string,
  searchParams: URLSearchParams
): TV3SurveyInvitesListQueryResult => {
  const unsupported = [...new Set(searchParams.keys())].filter((key) => !SUPPORTED_PARAMS.has(key));
  if (unsupported.length > 0) {
    return {
      ok: false,
      status: 400,
      invalidParams: unsupported.map((name) => ({
        name,
        reason: `Unsupported query parameter. Use only ${[...SUPPORTED_PARAMS].join(", ")}.`,
        code: "unsupported_field",
      })),
    };
  }

  const statuses = collectMultiValueQueryParam(searchParams, STATUS_IN);
  const references = [...new Set(searchParams.getAll(EXTERNAL_REFERENCE_IN))];
  if (references.length > SURVEY_INVITES_EXTERNAL_REFERENCE_FILTER_MAX) {
    return {
      ok: false,
      status: 422,
      invalidParams: [
        {
          name: EXTERNAL_REFERENCE_IN,
          reason: `At most ${SURVEY_INVITES_EXTERNAL_REFERENCE_FILTER_MAX} external references per list; this asks for ${references.length}.`,
          code: "limit_exceeded",
        },
      ],
    };
  }

  const single = (key: string) => readTrimmedQueryParam(searchParams, key);
  const parsed = ZRawQuery.safeParse({
    limit: searchParams.get("limit") ?? undefined,
    cursor: single("cursor"),
    [STATUS_IN]: statuses.length > 0 ? statuses : undefined,
    [EXTERNAL_REFERENCE_IN]: references.length > 0 ? references : undefined,
    distributionId: single("distributionId"),
    contactId: single("contactId"),
    workflowId: single("workflowId"),
    [CREATED_AT_GTE]: single(CREATED_AT_GTE),
    [CREATED_AT_GT]: single(CREATED_AT_GT),
    [CREATED_AT_LTE]: single(CREATED_AT_LTE),
    [CREATED_AT_LT]: single(CREATED_AT_LT),
    sortBy: single("sortBy"),
    includeTotalCount: single("includeTotalCount"),
  });
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      invalidParams: parsed.error.issues.map((issue) => ({
        name: issue.path.map(String).join(".") || "query",
        reason: issue.message,
      })),
    };
  }

  const raw = parsed.data;
  const filter: TSurveyInviteListFilter = {
    surveyId,
    statuses: raw[STATUS_IN],
    externalReferences: raw[EXTERNAL_REFERENCE_IN],
    distributionId: raw.distributionId,
    contactId: raw.contactId,
    workflowId: raw.workflowId,
    createdAtGte: raw[CREATED_AT_GTE],
    createdAtGt: raw[CREATED_AT_GT],
    createdAtLte: raw[CREATED_AT_LTE],
    createdAtLt: raw[CREATED_AT_LT],
  };

  const rangeIssues = createdAtRangeIssues(filter);
  if (rangeIssues.length > 0) return { ok: false, status: 400, invalidParams: rangeIssues };

  // Spread, so a filter added to the type is in the binding without anyone listing it.
  const fingerprint = computeFilterFingerprint({ ...filter });

  let after: TV3SurveyInvitesListQuery["after"] = null;
  if (raw.cursor) {
    try {
      const cursor = decodeKeysetCursor(raw.cursor, {
        kind: SURVEY_INVITES_CURSOR_KIND,
        sortBy: raw.sortBy,
        fp: fingerprint,
      });
      after = { createdAt: new Date(cursor.value), id: cursor.id };
    } catch (error) {
      return {
        ok: false,
        status: 400,
        invalidParams: [
          { name: "cursor", reason: error instanceof Error ? error.message : "The cursor is invalid." },
        ],
      };
    }
  }

  return {
    ok: true,
    query: {
      filter,
      limit: raw.limit,
      sortBy: raw.sortBy,
      after,
      includeTotalCount: raw.includeTotalCount,
      fingerprint,
    },
  };
};
