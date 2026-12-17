/**
 * The `filter[createdAt][gte|gt|lte|lt]` family every v3 list that filters by creation time takes.
 *
 * A caller sending both forms of one bound has a bug, and picking one for them would hide it behind a
 * plausible-looking page, so both are refused rather than resolved by precedence; and the lower bound must
 * not be later than the upper one. Shared by the responses and survey invite lists.
 */

export const CREATED_AT_GTE = "filter[createdAt][gte]" as const;
export const CREATED_AT_GT = "filter[createdAt][gt]" as const;
export const CREATED_AT_LTE = "filter[createdAt][lte]" as const;
export const CREATED_AT_LT = "filter[createdAt][lt]" as const;

export type TCreatedAtRange = {
  createdAtGte?: Date;
  createdAtGt?: Date;
  createdAtLte?: Date;
  createdAtLt?: Date;
};

export const createdAtRangeIssues = (range: TCreatedAtRange): { name: string; reason: string }[] => {
  const issues: { name: string; reason: string }[] = [];

  if (range.createdAtGte !== undefined && range.createdAtGt !== undefined) {
    issues.push({ name: CREATED_AT_GT, reason: `Cannot be combined with ${CREATED_AT_GTE}.` });
  }

  if (range.createdAtLte !== undefined && range.createdAtLt !== undefined) {
    issues.push({ name: CREATED_AT_LT, reason: `Cannot be combined with ${CREATED_AT_LTE}.` });
  }

  const lower = range.createdAtGte ?? range.createdAtGt;
  const upper = range.createdAtLte ?? range.createdAtLt;

  if (lower && upper && lower > upper) {
    // Names the bound the caller actually sent. Reporting `gte` for a violation expressed with `gt`
    // points them at a parameter that is not in their request.
    issues.push({
      name: range.createdAtGte !== undefined ? CREATED_AT_GTE : CREATED_AT_GT,
      reason: "The lower bound must not be later than the upper bound.",
    });
  }

  return issues;
};
