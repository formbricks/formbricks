import type { TChartQuery } from "@formbricks/types/analysis";
import { type TChartQueryIssue, validateChartQuery } from "@/modules/ee/analysis/lib/chart-query-validator";
import { DRIVER_DIMENSION_IDS, DRIVER_SCORE_IDS } from "./query";

/** What a valid chart query still lacks to be a Key drivers query. */
export const findKeyDriversIssues = (query: TChartQuery): TChartQueryIssue[] => {
  const issues: TChartQueryIssue[] = [];
  const { measures = [], dimensions = [], timeDimensions = [] } = query;
  if (measures.length !== 1 || !DRIVER_SCORE_IDS.includes(measures[0])) {
    issues.push({
      name: "query.measures",
      reason: `Key drivers explains one score: send one of ${DRIVER_SCORE_IDS.join(", ")}.`,
    });
  }
  if (dimensions.length !== 1 || !DRIVER_DIMENSION_IDS.includes(dimensions[0])) {
    issues.push({
      name: "query.dimensions",
      reason: `Key drivers compares topics: send one of ${DRIVER_DIMENSION_IDS.join(", ")}.`,
    });
  }
  timeDimensions.forEach(({ granularity }, index) => {
    if (granularity) {
      issues.push({
        name: `query.timeDimensions[${index}].granularity`,
        reason: "Key drivers has no time axis: leave out the granularity and keep the date range.",
      });
    }
  });
  for (const key of ["order", "limit", "offset"] as const) {
    if (query[key] !== undefined) {
      issues.push({
        name: `query.${key}`,
        reason: "Key drivers shows every Topic with enough answers, strongest negative impact first.",
      });
    }
  }
  return issues;
};

/** The chart query validator, plus what a Key drivers query may not be. */
export const validateKeyDriversQuery = (
  ...args: Parameters<typeof validateChartQuery>
): ReturnType<typeof validateChartQuery> => {
  const validated = validateChartQuery(...args);
  if (!validated.ok) return validated;
  const issues = findKeyDriversIssues(validated.query);
  return issues.length > 0 ? { ok: false, issues } : validated;
};
