import { z } from "zod";
import { MAX_NOT_SHOWN_ID_LENGTH } from "./surveys/not-shown";

export const ZResponseFilterCondition = z.enum([
  "accepted",
  "clicked",
  "submitted",
  "skipped",
  "equals",
  "notEquals",
  "lessThan",
  "lessEqual",
  "greaterThan",
  "greaterEqual",
  "inRange",
  "notInRange",
  "includesAll",
  "includesOne",
  "uploaded",
  "notUploaded",
  "booked",
  "isCompletelySubmitted",
  "isPartiallySubmitted",
  "isEmpty",
  "isNotEmpty",
  "isAnyOf",
  "contains",
  "doesNotContain",
  "startsWith",
  "doesNotStartWith",
  "endsWith",
  "doesNotEndWith",
]);

// Comparison values are numbers for number-typed fields, ISO-8601 strings for date-typed ones —
// jsonb compares same-format ISO strings lexicographically, which is chronological (ENG-1848).
const ZResponseFilterCriteriaDataLessThan = z.object({
  op: z.literal(ZResponseFilterCondition.enum.lessThan),
  value: z.union([z.number(), z.string()]),
});

const ZResponseFilterCriteriaDataLessEqual = z.object({
  op: z.literal(ZResponseFilterCondition.enum.lessEqual),
  value: z.union([z.number(), z.string()]),
});

const ZResponseFilterCriteriaDataGreaterEqual = z.object({
  op: z.literal(ZResponseFilterCondition.enum.greaterEqual),
  value: z.union([z.number(), z.string()]),
});

const ZResponseFilterCriteriaDataGreaterThan = z.object({
  op: z.literal(ZResponseFilterCondition.enum.greaterThan),
  value: z.union([z.number(), z.string()]),
});

/**
 * Response filters are client-supplied and every entry below is expanded into Prisma filter clauses
 * by buildWhereClause, so unbounded arrays and records are a denial-of-service vector (ENG-3161).
 * These caps are defence in depth behind that builder's own clause budget — deliberately far above
 * any real survey, since the budget is what makes the cost provably finite.
 */
export const MAX_FILTER_VALUES = 1_000;

export const MAX_FILTER_KEYS = 500;

/**
 * A half-open `[min, max)` window over the stored value — `min` matches, `max` does not.
 *
 * It exists because a date-typed field is filtered at a coarser granularity than it is stored: the
 * response filter's date input emits a day (`2026-09-01`) while the column holds whatever arrived,
 * which is a day *or* an instant on it (`2026-09-01T10:30:00Z`). "On 2026-09-01" is therefore a
 * range over the instants of that day rather than an equality, and one condition per key is all the
 * grammar can carry — so the range is the condition (ENG-3232). `buildDateFieldCondition` is the
 * only producer; `buildWhereClause` expands it into `gte`/`lt`.
 *
 * Both bounds are written in the same ISO spelling as the stored values, which is what lets a single
 * lexicographic window cover both stored forms: `"2026-09-01" <= "2026-09-01T10:30:00Z" <
 * "2026-09-02"` holds as text exactly as it does in time.
 */
const ZResponseFilterCriteriaDataInRange = z.object({
  op: z.literal(ZResponseFilterCondition.enum.inRange),
  min: z.string(),
  max: z.string(),
});

/** The complement of {@link ZResponseFilterCriteriaDataInRange}; an absent value matches, as with `notEquals`. */
const ZResponseFilterCriteriaDataNotInRange = z.object({
  op: z.literal(ZResponseFilterCondition.enum.notInRange),
  min: z.string(),
  max: z.string(),
});

const ZResponseFilterCriteriaDataIncludesOne = z.object({
  op: z.literal(ZResponseFilterCondition.enum.includesOne),
  value: z.union([z.array(z.string()).max(MAX_FILTER_VALUES), z.array(z.number()).max(MAX_FILTER_VALUES)]),
});

const ZResponseFilterCriteriaDataIncludesAll = z.object({
  op: z.literal(ZResponseFilterCondition.enum.includesAll),
  value: z.array(z.string()).max(MAX_FILTER_VALUES),
});

// An equality value is compared against the value as it is *stored*, so there is no boolean member:
// a boolean-typed Embedded Data field stores the strings "true" / "false", never a jsonb boolean.
// ZResponseDataValue has no boolean member, so `normalizeBoolean` canonicalizes onto those two
// spellings at ingest and `coerceToEmbeddedDataType` reads them back — and neither `variables`
// (string | number) nor `meta` can hold one either. A jsonb boolean here could therefore only ever
// describe a condition that matches no row, which is exactly what it did (ENG-3231).
export const ZResponseFilterCriteriaDataEquals = z.object({
  op: z.literal(ZResponseFilterCondition.enum.equals),
  value: z.union([z.string(), z.number()]),
});

export const ZResponseFilterCriteriaDataNotEquals = z.object({
  op: z.literal(ZResponseFilterCondition.enum.notEquals),
  value: z.union([z.string(), z.number()]),
});

const ZResponseFilterCriteriaDataAccepted = z.object({
  op: z.literal(ZResponseFilterCondition.enum.accepted),
});

const ZResponseFilterCriteriaDataClicked = z.object({
  op: z.literal(ZResponseFilterCondition.enum.clicked),
});

const ZResponseFilterCriteriaDataSubmitted = z.object({
  op: z.literal(ZResponseFilterCondition.enum.submitted),
});

const ZResponseFilterCriteriaDataSkipped = z.object({
  op: z.literal(ZResponseFilterCondition.enum.skipped),
});

const ZResponseFilterCriteriaDataUploaded = z.object({
  op: z.literal(ZResponseFilterCondition.enum.uploaded),
});

const ZResponseFilterCriteriaDataNotUploaded = z.object({
  op: z.literal(ZResponseFilterCondition.enum.notUploaded),
});

const ZResponseFilterCriteriaDataBooked = z.object({
  op: z.literal(ZResponseFilterCondition.enum.booked),
});

const ZResponseFilterCriteriaMatrix = z.object({
  op: z.literal("matrix"),
  value: z.record(z.string(), z.string()),
});

const ZResponseFilterCriteriaIsEmpty = z.object({
  op: z.literal(ZResponseFilterCondition.enum.isEmpty),
});

const ZResponseFilterCriteriaIsNotEmpty = z.object({
  op: z.literal(ZResponseFilterCondition.enum.isNotEmpty),
});

const ZResponseFilterCriteriaIsAnyOf = z.object({
  op: z.literal(ZResponseFilterCondition.enum.isAnyOf),
  value: z.record(z.string(), z.array(z.string())),
});

export const ZResponseFilterCriteriaContains = z.object({
  op: z.literal(ZResponseFilterCondition.enum.contains),
  value: z.string(),
});

export const ZResponseFilterCriteriaDoesNotContain = z.object({
  op: z.literal(ZResponseFilterCondition.enum.doesNotContain),
  value: z.string(),
});

export const ZResponseFilterCriteriaStartsWith = z.object({
  op: z.literal(ZResponseFilterCondition.enum.startsWith),
  value: z.string(),
});

export const ZResponseFilterCriteriaDoesNotStartWith = z.object({
  op: z.literal(ZResponseFilterCondition.enum.doesNotStartWith),
  value: z.string(),
});

export const ZResponseFilterCriteriaEndsWith = z.object({
  op: z.literal(ZResponseFilterCondition.enum.endsWith),
  value: z.string(),
});

export const ZResponseFilterCriteriaDoesNotEndWith = z.object({
  op: z.literal(ZResponseFilterCondition.enum.doesNotEndWith),
  value: z.string(),
});

const ZResponseFilterCriteriaFilledOut = z.object({
  op: z.literal("filledOut"),
});

const ZResponseFilterCriteriaIsSet = z.object({
  op: z.literal("isSet"),
});

const ZResponseFilterCriteriaIsNotSet = z.object({
  op: z.literal("isNotSet"),
});

/**
 * Condition grammar for the typed Embedded Data + reserved-field filter groups (ENG-1848). One
 * union serves both groups: which subset a field actually offers is decided by its `dataType` at
 * the UI (string → equality + text ops, number → equality + comparisons, date → equality +
 * before/after over ISO strings), and `buildWhereClause` only translates.
 *
 * A date-typed field is the exception to "the UI picks the op": its *value* decides too, because a
 * day-granular value cannot be compared to a stored instant by equality. `buildDateFieldCondition`
 * rewrites those rows onto the range members below (ENG-3232).
 */
export const ZTypedFieldFilterCondition = z.union([
  ZResponseFilterCriteriaDataEquals,
  ZResponseFilterCriteriaDataNotEquals,
  ZResponseFilterCriteriaContains,
  ZResponseFilterCriteriaDoesNotContain,
  ZResponseFilterCriteriaStartsWith,
  ZResponseFilterCriteriaDoesNotStartWith,
  ZResponseFilterCriteriaEndsWith,
  ZResponseFilterCriteriaDoesNotEndWith,
  ZResponseFilterCriteriaDataLessThan,
  ZResponseFilterCriteriaDataLessEqual,
  ZResponseFilterCriteriaDataGreaterEqual,
  ZResponseFilterCriteriaDataGreaterThan,
  ZResponseFilterCriteriaDataInRange,
  ZResponseFilterCriteriaDataNotInRange,
  ZResponseFilterCriteriaIsSet,
  ZResponseFilterCriteriaIsNotSet,
]);

export const ZQuotasFilterCriteriaScreenedIn = z.object({
  op: z.literal("screenedIn"),
});

export const ZQuotasFilterCriteriaScreenedOut = z.object({
  op: z.literal("screenedOut"),
});

export const ZQuotasFilterCriteriaScreenedOutNotInQuota = z.object({
  op: z.literal("screenedOutNotInQuota"),
});

/**
 * A reviewer's verdict on a response (ENG-6780). Mirrors the `ResponseOutcome` database enum; a response
 * with no verdict carries `null`, which is not a value of this enum. Marking never deletes: every count,
 * list, webhook and integration still includes the response.
 */
export const ZResponseOutcome = z.enum(["lowQuality"]);

export type TResponseOutcome = z.infer<typeof ZResponseOutcome>;

/**
 * The statuses the Responses quick filter offers. Complete and Partial follow `finished`, Low quality
 * follows `outcome`: a Low quality response is also Complete or Partial.
 */
export const ZResponseStatusFilter = z.enum(["complete", "partial", "lowQuality"]);

export type TResponseStatusFilter = z.infer<typeof ZResponseStatusFilter>;

/** A block, element, option, row or column id a shown / not shown filter names. */
const ZResponseFilterShownId = z.string().min(1).max(MAX_NOT_SHOWN_ID_LENGTH);

/**
 * Shown / not shown (ENG-6951): whether a response's not-shown record (ADR 0029) says the respondent
 * was shown a block, an element, or an element's option, matrix row or matrix column.
 *
 * - `notShown`: the record lists the target, or the element or block holding it.
 * - `shown`: the respondent reached it and it was not hidden. The record lists neither the target nor
 *   what holds it, and the element (for a block: one of its elements) has an answer or a time entry,
 *   which the survey writes for every element on a page the respondent submitted.
 *
 * A response with no record (`notShown` null: collected before 6.2 or by an older cached survey) is
 * unknown and matches neither.
 */
const ZResponseFilterShownOp = z.enum(["shown", "notShown"]);

export const ZResponseFilterCriteriaShown = z.discriminatedUnion("target", [
  z.object({ target: z.literal("block"), blockId: ZResponseFilterShownId, op: ZResponseFilterShownOp }),
  z.object({ target: z.literal("element"), elementId: ZResponseFilterShownId, op: ZResponseFilterShownOp }),
  z.object({
    target: z.literal("option"),
    elementId: ZResponseFilterShownId,
    itemId: ZResponseFilterShownId,
    op: ZResponseFilterShownOp,
  }),
  z.object({
    target: z.literal("row"),
    elementId: ZResponseFilterShownId,
    itemId: ZResponseFilterShownId,
    op: ZResponseFilterShownOp,
  }),
  z.object({
    target: z.literal("column"),
    elementId: ZResponseFilterShownId,
    itemId: ZResponseFilterShownId,
    op: ZResponseFilterShownOp,
  }),
]);

export type TResponseFilterCriteriaShown = z.infer<typeof ZResponseFilterCriteriaShown>;

/** One condition on a `data` key: a question, or an ingested field under its storage key. */
export const ZResponseFilterCriteriaDataCondition = z.union([
  ZResponseFilterCriteriaDataLessThan,
  ZResponseFilterCriteriaDataLessEqual,
  ZResponseFilterCriteriaDataGreaterEqual,
  ZResponseFilterCriteriaDataGreaterThan,
  // An ingested date field filters through `data` under its storage key, so the day window a
  // date-only filter value means has to be expressible here too (ENG-3232).
  ZResponseFilterCriteriaDataInRange,
  ZResponseFilterCriteriaDataNotInRange,
  ZResponseFilterCriteriaDataIncludesOne,
  ZResponseFilterCriteriaDataIncludesAll,
  ZResponseFilterCriteriaDataEquals,
  ZResponseFilterCriteriaDataNotEquals,
  ZResponseFilterCriteriaDataAccepted,
  ZResponseFilterCriteriaDataClicked,
  ZResponseFilterCriteriaDataSubmitted,
  ZResponseFilterCriteriaDataSkipped,
  ZResponseFilterCriteriaDataUploaded,
  ZResponseFilterCriteriaDataNotUploaded,
  ZResponseFilterCriteriaDataBooked,
  ZResponseFilterCriteriaMatrix,
  ZResponseFilterCriteriaIsEmpty,
  ZResponseFilterCriteriaIsNotEmpty,
  ZResponseFilterCriteriaIsAnyOf,
  ZResponseFilterCriteriaFilledOut,
  // Text ops for string-typed ingested Embedded Data fields, which filter through `data`
  // under their storage key (ENG-1848).
  ZResponseFilterCriteriaContains,
  ZResponseFilterCriteriaDoesNotContain,
  ZResponseFilterCriteriaStartsWith,
  ZResponseFilterCriteriaDoesNotStartWith,
  ZResponseFilterCriteriaEndsWith,
  ZResponseFilterCriteriaDoesNotEndWith,
]);
