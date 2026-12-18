import type {
  TBaseFilter,
  TBaseFilters,
  TSegmentSurveyInteractionFilterValue,
} from "@formbricks/types/segment";

/**
 * ENG-7539: how the editor shows a survey-interaction rule. A rule some of whose surveys the viewer can't
 * see (the read left them out and counted them in `hiddenSurveyCount`) is locked as a whole: it can be
 * removed, but its operator, survey scope, time window and visible surveys are read-only, and the server
 * puts the hidden surveys back on save.
 */
export interface TSurveyInteractionRuleLock {
  isLocked: boolean;
  hiddenSurveyCount: number;
  /** Every survey of the rule is hidden: a chip saying how many stands in for the survey picker. */
  showsHiddenSurveysChip: boolean;
  /** Some are visible: the picker shows those read-only, and a note says how many more the rule holds. */
  showsMoreHiddenSurveysNote: boolean;
  /** A `specific` rule naming no survey at all is incomplete; a locked one still names its hidden ones. */
  needsSurveySelection: boolean;
}

export const getSurveyInteractionRuleLock = (
  value: Pick<TSegmentSurveyInteractionFilterValue, "surveyIds" | "hiddenSurveyCount">
): TSurveyInteractionRuleLock => {
  const hiddenSurveyCount = value.hiddenSurveyCount ?? 0;
  const isLocked = hiddenSurveyCount > 0;
  const hasVisibleSurveys = value.surveyIds.length > 0;
  return {
    isLocked,
    hiddenSurveyCount,
    showsHiddenSurveysChip: isLocked && !hasVisibleSurveys,
    showsMoreHiddenSurveysNote: isLocked && hasVisibleSurveys,
    needsSurveySelection: !isLocked && !hasVisibleSurveys,
  };
};

/**
 * ENG-7539: the workspace surveys a rule's picker offers. No segment may newly name a Restricted survey, so
 * one is offered only where the rule already names it, or in its own survey's private segment (titled with
 * that survey's id). Every other survey stays selectable, including the one being edited: "have not seen"
 * on a survey's own segment is a legitimate re-contact rule.
 */
export const getSelectableRuleSurveys = <T extends { id: string; restricted: boolean }>(
  surveys: readonly T[],
  { surveyIds, ownSurveyId }: { surveyIds: readonly string[]; ownSurveyId?: string }
): T[] =>
  surveys.filter(
    (survey) => !survey.restricted || survey.id === ownSurveyId || surveyIds.includes(survey.id)
  );

/**
 * ENG-7539: whether a filter tree holds a locked rule (one with surveys the viewer can't see). "Save as new
 * segment" is off then: a new segment would get only the visible surveys, silently dropping the others.
 */
export const hasLockedSurveyInteractionRule = (filters: TBaseFilters): boolean => {
  const pending: unknown[] = [filters];
  while (pending.length > 0) {
    const node = pending.pop();
    if (!Array.isArray(node)) continue;
    for (const filter of node as TBaseFilter[]) {
      const resource = filter?.resource;
      if (Array.isArray(resource)) pending.push(resource);
      else if (resource?.root?.type === "surveyInteraction") {
        const value = resource.value as Partial<TSegmentSurveyInteractionFilterValue> | undefined;
        if ((value?.hiddenSurveyCount ?? 0) > 0) return true;
      }
    }
  }
  return false;
};
