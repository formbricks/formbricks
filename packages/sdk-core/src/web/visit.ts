import { errorName } from "@formbricks/types/error-handlers";
import {
  type TShowConditionsContext,
  type TShowConditionsEvaluation,
  evaluateShowConditions,
} from "@formbricks/types/show-conditions-evaluate";
import { emitDebugSurveyEvent, isDebugEnabled } from "@/lib/common/debug";
import { emitDebugEventToShell } from "@/lib/common/events";
import { Logger } from "@/lib/common/logger";
import type { TTargetingSurvey } from "@/types/config";
import type { TDebugSurveyEvent } from "@/types/debug";
import type { TPageFacts, TVisitEvent } from "@/web/messages";
import { WEB_STORAGE_KEYS } from "@/web/messages";
import { getDeviceInfo, getPageFacts, refreshStoredValue, setPageFacts } from "@/web/page";
import {
  getVisitSnapshot,
  recordCampaign,
  recordNavigation,
  recordPageHide,
  recordPageLoad,
  recordPathReplace,
} from "@/web/visit-store";

/**
 * Visit tracking and show conditions (ENG-3568, ENG-3875, ENG-3926), moved from the old JS Core's
 * `lib/visit/visit-tracking.ts` and `lib/survey/show-conditions.ts`. The web shell listens to the page
 * and sends a `visit` message for each change; the rules of what counts are here.
 */

let isTrackingVisit = false;

const reportVisit = (): void => {
  if (isDebugEnabled()) {
    emitDebugEventToShell({
      type: "visit",
      at: Date.now(),
      visit: getVisitSnapshot(),
      device: getDeviceInfo(),
    });
  }
};

/**
 * Counts this page into the visit, once per document, at the start of `setup()`: before anything that
 * can wait or bail out, and before the page's first view is tracked, so a trigger sees the page it
 * fired on. The shell's `visit` messages count only from here on.
 */
export const startVisitTracking = (): void => {
  if (isTrackingVisit) return;
  isTrackingVisit = true;

  const { path, search, referrer } = getPageFacts();
  recordPageLoad(path, referrer);
  recordCampaign(search);
  reportVisit();
};

/**
 * A page change the shell saw. It sends the visit key as read now, so a visit the site cleared
 * (`sessionStorage.clear()` on logout) starts over, as when the old JS Core read storage each time.
 */
export const receiveVisitEvent = (
  event: TVisitEvent,
  page: TPageFacts,
  stored: string | null | undefined
): void => {
  setPageFacts(page);
  if (!isTrackingVisit) return;
  refreshStoredValue(WEB_STORAGE_KEYS.visit.key, stored);

  switch (event) {
    case "navigation":
      recordNavigation(page.path);
      recordCampaign(page.search);
      reportVisit();
      return;
    case "replace":
      recordPathReplace(page.path);
      // A router that strips the UTM parameters after landing (a common clean-up) leaves the campaign the
      // page load already kept; one that adds them is keeping the campaign this page was reached with.
      recordCampaign(page.search);
      return;
    case "restore":
      // A page restored from the back/forward cache runs no scripts and no `setup()`, so this is the
      // only place it gets counted.
      recordPageLoad(page.path, page.referrer);
      recordCampaign(page.search);
      reportVisit();
      return;
    case "hide":
      recordPageHide();
      return;
    default:
  }
};

/** The page, visit and device that show conditions and creatives' Show when are checked against. */
export const getShowConditionsContext = (): TShowConditionsContext => {
  const { url, referrer } = getPageFacts();
  return { url, pageReferrer: referrer, visit: getVisitSnapshot(), device: getDeviceInfo() };
};

/**
 * Checks a survey's show conditions against this page, this visit and this device (ENG-3568,
 * ENG-3875). Called when a trigger fires and again right before the survey appears, since time on
 * site grows and an SPA can change page in between. A survey without conditions always passes.
 */
export const passesShowConditions = (
  survey: TTargetingSurvey,
  action: string | undefined,
  stage: TDebugSurveyEvent["stage"]
): boolean => {
  const conditions = survey.showConditions ?? null;
  if (!conditions && !isDebugEnabled()) return true;

  let evaluation: TShowConditionsEvaluation;
  try {
    evaluation = evaluateShowConditions(conditions, getShowConditionsContext());
  } catch (error) {
    // Malformed stored conditions (a draft saved through the API, then published on a schedule).
    // Fail closed, and never throw: the caller loops over every survey on the trigger, and a throw
    // would stop the ones after this survey from showing too.
    Logger.getInstance().error(
      `Survey "${survey.id}" skipped: its show conditions could not be read. ${errorName(error)}`
    );
    emitDebugSurveyEvent({ surveyId: survey.id, action, stage, outcome: "conditionsUnreadable" });
    return false;
  }

  if (!evaluation.passed) {
    Logger.getInstance().debug(`Survey "${survey.id}" skipped: its show conditions do not match.`);
  }
  emitDebugSurveyEvent({
    surveyId: survey.id,
    action,
    stage,
    outcome: evaluation.passed ? "conditionsPassed" : "conditionsFailed",
    showConditions: conditions,
    conditions: evaluation,
  });

  return evaluation.passed;
};
