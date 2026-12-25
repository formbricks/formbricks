import { z } from "zod";
import { ZId } from "./common";
import {
  MAX_FILTER_KEYS,
  MAX_FILTER_VALUES,
  ZQuotasFilterCriteriaScreenedIn,
  ZQuotasFilterCriteriaScreenedOut,
  ZQuotasFilterCriteriaScreenedOutNotInQuota,
  ZResponseFilterCriteriaContains,
  ZResponseFilterCriteriaDataCondition,
  ZResponseFilterCriteriaDataEquals,
  ZResponseFilterCriteriaDataNotEquals,
  ZResponseFilterCriteriaDoesNotContain,
  ZResponseFilterCriteriaDoesNotEndWith,
  ZResponseFilterCriteriaDoesNotStartWith,
  ZResponseFilterCriteriaEndsWith,
  ZResponseFilterCriteriaShown,
  ZResponseFilterCriteriaStartsWith,
  ZResponseOutcome,
  ZResponseStatusFilter,
  ZTypedFieldFilterCondition,
} from "./response-filter-conditions";

const ZResponseFilterCriteriaFields = z.object({
  finished: z.boolean().optional(),
  /** Only responses carrying this outcome. Absent means no constraint, not "without an outcome". */
  outcome: ZResponseOutcome.optional(),
  /**
   * Only responses without an outcome: the export's "leave Low quality out". Ignored when `outcome` selects
   * one. Set by the export route, never by the Responses filter.
   */
  excludeLowQuality: z.boolean().optional(),
  /**
   * "Any of these statuses": the Responses quick filter ticks several and means either. One status is
   * `finished` or `outcome`; like every field here, this is ANDed with the rest.
   */
  statuses: z.array(ZResponseStatusFilter).max(ZResponseStatusFilter.options.length).optional(),
  responseIds: z.array(ZId).optional(),
  createdAt: z
    .object({
      min: z.date().optional(),
      max: z.date().optional(),
    })
    .optional(),

  contactAttributes: z
    .record(
      z.string(),
      z.object({
        op: z.enum(["equals", "notEquals"]),
        value: z.union([z.string(), z.number()]),
      })
    )
    .optional(),

  data: z.record(z.string(), ZResponseFilterCriteriaDataCondition).optional(),

  /**
   * Further conditions on keys `data` already holds, all ANDed with it: a range on one question is
   * two rules ("> 1" and "< 5"), and `data` keeps one condition per key.
   */
  dataAnd: z
    .array(z.object({ key: z.string(), condition: ZResponseFilterCriteriaDataCondition }))
    .max(MAX_FILTER_KEYS)
    .optional(),

  /**
   * Typed filters on Embedded Data + reserved fields (ENG-1848).
   * - `variables`: computed embedded fields, keyed by storageKey (values live in `Response.variables`).
   * - `reserved`: reserved catalog fields, keyed by catalog entry name (`utmSource`, `deviceType`, …).
   *   The name→storage-path mapping is owned by `buildWhereClause`, which also drops names the
   *   survey's declared fields shadow — filters fail closed, consistent with recall/logic.
   */
  variables: z.record(z.string(), ZTypedFieldFilterCondition).optional(),
  reserved: z.record(z.string(), ZTypedFieldFilterCondition).optional(),

  tags: z
    .object({
      // `applied` expands to one relation subquery per tag in createFilterTags, so it carries the
      // same clause-expansion risk as the data filters above.
      applied: z.array(z.string()).max(MAX_FILTER_VALUES).optional(),
      notApplied: z.array(z.string()).max(MAX_FILTER_VALUES).optional(),
      // "Tagged with any of": the Responses quick filter ticks several tags and means either.
      appliedAny: z.array(z.string()).max(MAX_FILTER_VALUES).optional(),
    })
    .optional(),

  others: z
    .record(
      z.string(),
      z.union([
        z.object({
          op: z.enum(["equals", "notEquals"]),
          value: z.union([z.string(), z.number()]),
        }),
        // "Language is any of": the Responses quick filter ticks several languages at once.
        z.object({ op: z.literal("in"), value: z.array(z.string()).min(1).max(MAX_FILTER_VALUES) }),
      ])
    )
    .optional(),

  /**
   * The distribution a response came through, by distribution ID (ENG-8347). Its own field, not an
   * `others` entry: `others` maps a key straight onto a Response column. A response with no distribution
   * on a link survey counts under its Survey link (ADR 0113).
   */
  distribution: z
    .union([
      z.object({ op: z.enum(["equals", "notEquals"]), value: ZId }),
      z.object({ op: z.literal("in"), value: z.array(ZId).min(1).max(MAX_FILTER_VALUES) }),
    ])
    .optional(),

  meta: z
    .record(
      z.string(),
      z.union([
        ZResponseFilterCriteriaDataEquals,
        ZResponseFilterCriteriaDataNotEquals,
        ZResponseFilterCriteriaContains,
        ZResponseFilterCriteriaDoesNotContain,
        ZResponseFilterCriteriaStartsWith,
        ZResponseFilterCriteriaDoesNotStartWith,
        ZResponseFilterCriteriaEndsWith,
        ZResponseFilterCriteriaDoesNotEndWith,
      ])
    )
    .optional(),

  quotas: z
    .record(
      ZId,
      z.union([
        ZQuotasFilterCriteriaScreenedIn,
        ZQuotasFilterCriteriaScreenedOut,
        ZQuotasFilterCriteriaScreenedOutNotInQuota,
      ])
    )
    .optional(),

  /** Shown / not shown conditions on the not-shown record (ENG-6951), all ANDed. */
  shown: z.array(ZResponseFilterCriteriaShown).max(MAX_FILTER_KEYS).optional(),
});

/**
 * Every record field above is iterated per key by buildWhereClause, so an unbounded key count
 * multiplies the filter clauses it emits. z.record carries no size check in Zod 4, hence the
 * refinement — kept separate from the shape so the object literal stays untouched.
 */
export const ZResponseFilterCriteria = ZResponseFilterCriteriaFields.refine(
  (criteria) =>
    [
      criteria.contactAttributes,
      criteria.data,
      criteria.reserved,
      criteria.variables,
      criteria.others,
      criteria.meta,
      criteria.quotas,
    ].every((record) => !record || Object.keys(record).length <= MAX_FILTER_KEYS),
  { error: `A response filter may not carry more than ${MAX_FILTER_KEYS} conditions per field` }
);

export type TResponseFilterCriteria = z.infer<typeof ZResponseFilterCriteria>;

/**
 * Turns the `createdAt` range of a filter that went through JSON back into Dates. JSON writes a Date as
 * ISO text, and `createdAt`'s bounds are the only Dates in the filter. Each string bound goes through
 * `new Date()`, so text it cannot read becomes an invalid Date, which the schema refuses; anything that is
 * not a string is left for the schema to refuse.
 */
const reviveFilterDates = (filter: unknown): unknown => {
  if (typeof filter !== "object" || filter === null || !("createdAt" in filter)) return filter;
  const { createdAt } = filter;
  // An array is an object too; rebuilding it would turn `[]` into `{}`, which the schema accepts.
  if (typeof createdAt !== "object" || createdAt === null || Array.isArray(createdAt)) return filter;
  const revive = (value: unknown) => (typeof value === "string" ? new Date(value) : value);
  const { min, max } = createdAt as { min?: unknown; max?: unknown };
  return {
    ...filter,
    createdAt: {
      ...(min === undefined ? {} : { min: revive(min) }),
      ...(max === undefined ? {} : { max: revive(max) }),
    },
  };
};

/**
 * The Responses filter, read from JSON: a request body, a query parameter or a JSON column. The server
 * actions keep Dates across the wire, but `JSON.stringify` turns the `createdAt` bounds into strings,
 * which `ZResponseFilterCriteria` refuses. Parse any filter that crossed JSON with this one (ENG-7228).
 */
export const ZResponseFilterCriteriaFromJson = z.preprocess(reviveFilterDates, ZResponseFilterCriteria);
