import { z } from "zod";
import {
  zDistributionStatus,
  zDistributionType,
  zGetSurveyDistributionsV3Query,
} from "@formbricks/api-v3-schemas";
import { computeFilterFingerprint, decodeKeysetCursor } from "@/app/api/v3/lib/keyset-cursor";
import { readTrimmedQueryParam } from "@/app/api/v3/lib/query-params";
import type { InvalidParam } from "@/app/api/v3/lib/response";
import { collectMultiValueQueryParam } from "@/app/api/v3/surveys/parse-v3-surveys-list-query";
import {
  DISTRIBUTIONS_LIST_DEFAULT_LIMIT,
  DISTRIBUTIONS_LIST_MAX_LIMIT,
} from "@/modules/distributions/lib/limits";
import type { TDistributionListFilter } from "@/modules/distributions/lib/list";

/**
 * `GET /api/v3/surveys/{surveyId}/distributions` query parsing. A query arrives as strings, some repeated,
 * which the generated typed schema can't read; this parser does that and reuses the generated enums, so
 * the accepted values still come from the contract. The cursor is the shared keyset token (creation time
 * and id), bound to the sort and a fingerprint of the filters.
 */

/** The collection this endpoint's cursors belong to, so another collection's token can't validate. */
export const DISTRIBUTIONS_CURSOR_KIND = "survey-distributions";

const STATUS_IN = "filter[status][in]";
const TYPE_IN = "filter[type][in]";

const SUPPORTED_PARAMS = new Set<string>(Object.keys(zGetSurveyDistributionsV3Query.shape));

const ZRawQuery = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(DISTRIBUTIONS_LIST_MAX_LIMIT)
    .default(DISTRIBUTIONS_LIST_DEFAULT_LIMIT),
  cursor: z.string().min(1).optional(),
  [STATUS_IN]: z.array(zDistributionStatus).min(1).optional(),
  [TYPE_IN]: z.array(zDistributionType).min(1).optional(),
  sortBy: z.enum(["createdAt", "-createdAt"]).default("createdAt"),
  includeTotalCount: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .default(false),
});

export type TV3DistributionsListQuery = {
  filter: TDistributionListFilter;
  limit: number;
  sortBy: "createdAt" | "-createdAt";
  after: { createdAt: Date; id: string } | null;
  includeTotalCount: boolean;
  fingerprint: string;
};

export type TV3DistributionsListQueryResult =
  | { ok: true; query: TV3DistributionsListQuery }
  | { ok: false; invalidParams: InvalidParam[] };

export const parseV3DistributionsListQuery = (
  surveyId: string,
  searchParams: URLSearchParams
): TV3DistributionsListQueryResult => {
  const unsupported = [...new Set(searchParams.keys())].filter((key) => !SUPPORTED_PARAMS.has(key));
  if (unsupported.length > 0) {
    return {
      ok: false,
      invalidParams: unsupported.map((name) => ({
        name,
        reason: `Unsupported query parameter. Use only ${[...SUPPORTED_PARAMS].join(", ")}.`,
        code: "unsupported_field",
      })),
    };
  }

  const statuses = collectMultiValueQueryParam(searchParams, STATUS_IN);
  const types = collectMultiValueQueryParam(searchParams, TYPE_IN);
  const single = (key: string) => readTrimmedQueryParam(searchParams, key);
  const parsed = ZRawQuery.safeParse({
    limit: searchParams.get("limit") ?? undefined,
    cursor: single("cursor"),
    [STATUS_IN]: statuses.length > 0 ? statuses : undefined,
    [TYPE_IN]: types.length > 0 ? types : undefined,
    sortBy: single("sortBy"),
    includeTotalCount: single("includeTotalCount"),
  });
  if (!parsed.success) {
    return {
      ok: false,
      invalidParams: parsed.error.issues.map((issue) => ({
        name: issue.path.map(String).join(".") || "query",
        reason: issue.message,
      })),
    };
  }

  const raw = parsed.data;
  const filter: TDistributionListFilter = { surveyId, statuses: raw[STATUS_IN], types: raw[TYPE_IN] };
  // Spread, so a filter added to the type is in the binding without anyone listing it.
  const fingerprint = computeFilterFingerprint({ ...filter });

  let after: TV3DistributionsListQuery["after"] = null;
  if (raw.cursor) {
    try {
      const cursor = decodeKeysetCursor(raw.cursor, {
        kind: DISTRIBUTIONS_CURSOR_KIND,
        sortBy: raw.sortBy,
        fp: fingerprint,
      });
      after = { createdAt: new Date(cursor.value), id: cursor.id };
    } catch (error) {
      return {
        ok: false,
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
