import { TFunction } from "i18next";
import { ZEditedSegmentFilters } from "@formbricks/types/segment";
import { TSurvey, TSurveyStatus, getStoredCtaUrlCheck } from "@formbricks/types/surveys/types";
import { getElementsWithEmptyFallbackValue } from "@/lib/utils/recall";
import { type TPublishedLockContext, getPublishedLockIssues } from "./published-lock-issues";
import { hasValidSurveyClosedMessageHeading, isMissingRequiredTrigger } from "./validation";
import { getSchemaIssues } from "./validation-issue-mapping";
import { TEditorIssue, TIssueTab, withKey } from "./validation-issue-types";

// The issue types, field keys and schema mapping live in their own files; this module collects them.
export type { TEditorIssue, TIssueTab } from "./validation-issue-types";
export { getIssueFieldKey, isInlineIssueField, toIssueFieldKey } from "./validation-issue-types";
export { getSchemaIssues } from "./validation-issue-mapping";

interface TSurveyRuleContext {
  survey: TSurvey;
  selectedLanguageCode: string;
  finishedResponseCount?: number;
}

/** The checks beyond the schema: a recall fallback left empty, targeting, the response limit, the closed message. */
export const getSurveyRuleIssues = (
  { survey, selectedLanguageCode, finishedResponseCount }: TSurveyRuleContext,
  t: TFunction
): TEditorIssue[] => {
  const issues: TEditorIssue[] = [];
  const settingsIssue = (field: string, message: string) =>
    withKey({ tab: "settings", targetId: null, level: "question", field, message, location: null });

  // Every question, not just the first: the list only shrinks, so one left out is never shown later.
  for (const question of getElementsWithEmptyFallbackValue(survey, selectedLanguageCode)) {
    issues.push(
      withKey({
        tab: "elements",
        targetId: question.id,
        level: "question",
        field: "fallback",
        message: t("workspace.surveys.edit.fallback_missing"),
        location: null,
      })
    );
  }

  if (survey.type === "app" && survey.segment?.id === "temp") {
    const parsedFilters = ZEditedSegmentFilters.safeParse(survey.segment.filters);
    if (!parsedFilters.success) {
      const message =
        // eslint-disable-next-line typescript/prefer-nullish-coalescing -- An empty validation message must still show the targeting error.
        parsedFilters.error.issues.find((issue) => issue.code === "custom")?.message ||
        t("workspace.surveys.edit.invalid_targeting");
      issues.push(settingsIssue("targeting", message));
    }
  }

  if (survey.autoComplete !== null && finishedResponseCount !== undefined) {
    if (survey.autoComplete === 0) {
      issues.push(
        settingsIssue("responseLimit", t("workspace.surveys.edit.response_limit_can_t_be_set_to_0"))
      );
    } else if (survey.autoComplete <= finishedResponseCount) {
      issues.push(
        settingsIssue(
          "responseLimit",
          t("workspace.surveys.edit.response_limit_needs_to_exceed_number_of_received_responses", {
            responseCount: finishedResponseCount,
          })
        )
      );
    }
  }

  if (!hasValidSurveyClosedMessageHeading(survey)) {
    issues.push(
      settingsIssue("closedMessage", t("workspace.surveys.edit.survey_closed_message_heading_required"))
    );
  }

  return issues;
};

/** Custom CSS the server would refuse: the Styling tab says why. */
export const getCustomCssIssue = (t: TFunction): TEditorIssue =>
  withKey({
    tab: "styling",
    targetId: null,
    level: "question",
    field: "customCss",
    message: t("workspace.custom_css.fix_errors_before_saving"),
    location: null,
  });

/**
 * The status a save from the editor heads for, which decides whether a missing trigger counts: a draft goes
 * live, or is scheduled (and so lands paused) when it has a publish date; a live survey keeps its status.
 */
export const getPublishTargetStatus = (survey: Pick<TSurvey, "status" | "publishOn">): TSurveyStatus => {
  if (survey.status !== "draft") return survey.status;
  return survey.publishOn ? "paused" : "inProgress";
};

export interface TCollectIssuesContext extends TSurveyRuleContext {
  /** The status the survey is heading for: publishing needs a trigger, a plain draft save does not. */
  targetStatus: TSurveyStatus;
  isOpenedByCreative: boolean;
  isCustomCssBlocking: boolean;
  locale: string;
  /** For a survey that has left draft: what the server stores and the option texts the author unlocked. */
  publishedLock?: TPublishedLockContext;
  /**
   * What the server stores as of the editor's latest successful save, which `publishedLock.storedSurvey`
   * only catches up with once the refresh that save starts has landed (ENG-7503).
   */
  persistedSurvey?: TSurvey;
}

/** Every issue standing between the survey and a successful save at `targetStatus`. */
export const collectEditorIssues = (context: TCollectIssuesContext, t: TFunction): TEditorIssue[] => {
  const issues: TEditorIssue[] = [];

  if (isMissingRequiredTrigger(context.survey, context.targetStatus, context.isOpenedByCreative)) {
    issues.push(
      withKey({
        tab: "settings",
        targetId: null,
        level: "field",
        field: "trigger",
        message: t("workspace.surveys.edit.please_set_a_survey_trigger"),
        location: null,
      })
    );
  }

  if (context.isCustomCssBlocking) issues.push(getCustomCssIssue(t));

  // The CTA URLs the server already stores may stay, unless the save publishes a draft (ENG-2586).
  const storedSurvey = context.persistedSurvey ?? context.publishedLock?.storedSurvey;
  const isStoredCtaUrl = storedSurvey ? getStoredCtaUrlCheck(storedSurvey, context.targetStatus) : undefined;
  issues.push(
    ...getSchemaIssues(context.survey, t, context.locale, isStoredCtaUrl),
    ...getSurveyRuleIssues(context, t)
  );
  if (context.publishedLock && storedSurvey) {
    const lock = { ...context.publishedLock, storedSurvey };
    issues.push(...getPublishedLockIssues(context.survey, lock, t, context.locale));
  }

  // The same problem can come up twice (two schema issues on one field).
  const seen = new Set<string>();
  return sortIssuesForSummary(
    issues.filter((issue) => !seen.has(issue.key) && !!seen.add(issue.key)),
    context.survey
  );
};

/** What decides whether two issues are "the same place": the card it sits on, else the tab and field. */
const getIssueIdentity = (issue: TEditorIssue): string =>
  issue.targetId ?? `${issue.tab}:${issue.field ?? ""}:${issue.languageCode ?? ""}`;

/** The places a list of issues sits on: what `reconcileIssues` remembers as flagged. */
export const getFlaggedPlaces = (issues: TEditorIssue[]): Set<string> =>
  new Set(issues.map(getIssueIdentity));

/**
 * After the first failed attempt the issues follow the survey as the author edits. A place that was not
 * flagged then stays unflagged, so a question just added and not yet filled in is not marked until the
 * next publish; places flagged by the attempt update, disappear once fixed, and come back if the author
 * breaks them again (the places are those of the attempt, not of what is left on screen).
 */
export const reconcileIssues = (flagged: ReadonlySet<string>, next: TEditorIssue[]): TEditorIssue[] =>
  next.filter((issue) => flagged.has(getIssueIdentity(issue)));

export const areIssueListsEqual = (a: TEditorIssue[], b: TEditorIssue[]): boolean =>
  a.length === b.length && a.every((issue, index) => issue.key === b[index].key);

/** The ids of every card or row carrying an issue; what the red bars and borders are drawn from. */
export const getIssueTargetIds = (issues: TEditorIssue[]): string[] => [
  ...new Set(issues.flatMap((issue) => (issue.targetId ? [issue.targetId] : []))),
];

const TAB_ORDER: TIssueTab[] = ["elements", "flow", "settings", "styling", "language", "followUps"];

/** Where each card, block or rule sits in the survey, top to bottom: the welcome card, the blocks, the endings. */
const getTargetPositions = (survey: TSurvey): Map<string, number> => {
  const positions = new Map<string, number>();
  const add = (id: string) => {
    if (!positions.has(id)) positions.set(id, positions.size);
  };

  add("start");
  survey.startLogic?.forEach((rule) => add(rule.id));
  for (const block of survey.blocks) {
    add(block.id);
    block.elements.forEach((element) => add(element.id));
    block.logic?.forEach((rule) => add(rule.id));
  }
  survey.endings.forEach((ending) => add(ending.id));
  return positions;
};

/**
 * Issues in the order a person would work through the editor: tabs left to right, then top to bottom in the
 * survey. The schema reports problems in its own order, which is not the page's, so "first" would not be.
 * Issues with no card to sit on (a Settings problem) follow the ones that have one, in the order they came.
 */
export const sortIssuesForSummary = (issues: TEditorIssue[], survey: TSurvey): TEditorIssue[] => {
  const positions = getTargetPositions(survey);
  const positionOf = (issue: TEditorIssue) =>
    issue.targetId === null
      ? Number.MAX_SAFE_INTEGER
      : (positions.get(issue.targetId) ?? Number.MAX_SAFE_INTEGER);

  return [...issues].sort(
    (a, b) => TAB_ORDER.indexOf(a.tab) - TAB_ORDER.indexOf(b.tab) || positionOf(a) - positionOf(b)
  );
};

/** The issues of one field of one card; the card's own "whole card" issues have a null field. */
export const getFieldIssue = (
  issues: TEditorIssue[],
  targetId: string,
  field: string | null
): TEditorIssue | undefined => issues.find((issue) => issue.targetId === targetId && issue.field === field);
