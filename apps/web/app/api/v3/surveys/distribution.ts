import { dropUnfinishedShowConditions } from "@formbricks/types/show-conditions";
import {
  ZSurveyDisplayIntervalDays,
  getDisplayIntervalDays,
} from "@formbricks/types/surveys/display-interval";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { isOwnPrivateSegment } from "@/lib/survey/segment-ownership";
import type { TV3SurveyDistribution, TV3SurveyTargeting, TV3SurveyTargetingFilters } from "./schemas";

const responseLimitOrNull = (value: number | null): number | null =>
  typeof value === "number" && value >= 1 ? value : null;
const nonNegativeOrNull = (value: number | null): number | null =>
  typeof value === "number" && value >= 0 ? value : null;
const percentageOrNull = (value: number | null): number | null =>
  typeof value === "number" && value >= 0.01 && value <= 100 ? value : null;
/** The days a stored survey is shown again after: `null` when its option isn't `displayOnce` (ADR 0128). */
const displayIntervalDaysOrNull = (survey: TSurvey): number | null =>
  ZSurveyDisplayIntervalDays.catch(null).parse(getDisplayIntervalDays(survey));

/** Internal survey triggers → the public `{ actionClassId }[]` shape. */
function surveyTriggersToV3(triggers: TSurvey["triggers"]): TV3SurveyDistribution["triggers"] {
  return triggers.map((trigger) => ({ actionClassId: trigger.actionClass.id }));
}

/**
 * Build the public `distribution` block from a stored survey — the single mapper used by both the GET
 * serializer and the PATCH document reconstruction (so the two can't drift). Defensively clamps any
 * stored value that predates or violates the current public constraints to a schema-valid one, so
 * reconstructing an existing survey for PATCH never fails and GET never emits out-of-contract values.
 * For normally-authored surveys these clamps are no-ops.
 */
export function surveyToV3Distribution(survey: TSurvey): TV3SurveyDistribution {
  return {
    displayOption: survey.displayOption,
    displayPercentage: percentageOrNull(survey.displayPercentage),
    displayLimit: nonNegativeOrNull(survey.displayLimit),
    displayIntervalDays: displayIntervalDaysOrNull(survey),
    recontactDays: nonNegativeOrNull(survey.recontactDays),
    autoClose: nonNegativeOrNull(survey.autoClose),
    keepEndingCardOpen: survey.keepEndingCardOpen ?? false,
    autoComplete: responseLimitOrNull(survey.autoComplete),
    delay: nonNegativeOrNull(survey.delay) ?? 0,
    // A draft can hold a row its author has not filled in yet; it never passes, so it is left out.
    showConditions: dropUnfinishedShowConditions(survey.showConditions),
    finishLater: survey.finishLater ?? null,
    triggers: surveyTriggersToV3(survey.triggers),
  };
}

/**
 * Build the public `targeting` block from a stored survey's segment: the survey's own filters (empty =
 * "show everyone"), or, for a survey targeted with a saved segment, which segment (ENG-7746). A segment
 * the survey doesn't own alone is never presented as its filters: a PATCH that changes them is refused,
 * since writing them would retarget every other survey on it (ENG-7269).
 */
export function surveyToV3Targeting(survey: TSurvey): TV3SurveyTargeting {
  if (survey.segment && !isOwnPrivateSegment(survey, survey.segment.id)) {
    return { segmentId: survey.segment.id };
  }
  return { filters: survey.segment?.filters ?? [] };
}

/**
 * The filters a stored survey is targeted with, whichever segment holds them: what a Formbricks file
 * carries, since a saved segment's id means nothing in another workspace.
 */
export function surveyToV3TargetingFilters(survey: TSurvey): TV3SurveyTargetingFilters {
  return survey.segment?.filters ?? [];
}

/**
 * Public `distribution` scalars → the internal survey scalar columns (used by the create and patch
 * write paths). Triggers are intentionally excluded — create resolves them to full action-class
 * objects and patch turns them into a relation diff, so each caller handles triggers itself.
 */
export function v3DistributionToScalars(
  distribution: TV3SurveyDistribution
): Omit<TV3SurveyDistribution, "triggers"> {
  const { triggers: _triggers, ...scalars } = distribution;
  return scalars;
}
