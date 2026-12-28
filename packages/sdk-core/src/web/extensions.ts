import { getClockOffset } from "@formbricks/creatives";
import { Config } from "@/lib/common/config";
import type { TExtensions } from "@/lib/common/extensions";
import { passesSkippedRules } from "@/lib/survey/finish-later";
import { getActiveState } from "@/lib/workspace/active-state";
import {
  isOpenedByCreative,
  reconcileCreatives,
  recordCreativeAction,
  removeCreatives,
  showCachedCreatives,
} from "@/web/creatives";
import { forgetDismissedId } from "@/web/dismissed-creatives";
import {
  fetchWithEarlierAnswers,
  forgetInProgress,
  reconcileInProgress,
  startShow,
} from "@/web/finish-later";
import { sendClickActions } from "@/web/no-code";
import { closePopup, forgetPopupTurns, sendPopupSurveyShow } from "@/web/popups";
import { getUnfinishedState } from "@/web/show-unfinished";
import { extendSurveyProps } from "@/web/survey-props";
import { passesShowConditions, startVisitTracking } from "@/web/visit";

/** The web build's rules, at the hooks shared code calls (spec section 1). */
export const webExtensions: TExtensions = {
  onSetupStarted: startVisitTracking,
  onCachedStateLoaded: () => {
    const config = Config.getInstance().peek();
    if (config) sendClickActions(getActiveState(config));
    showCachedCreatives();
  },
  onRefreshFailed: removeCreatives,
  onWorkspaceFetched: (state) => {
    sendClickActions(state);
    // Worked out on arrival and kept with the state: creative schedules run on the server's clock.
    return { ...state, clockOffset: getClockOffset(state.serverTime, Date.now()) };
  },
  onWorkspaceRefreshed: () => {
    reconcileCreatives();
    reconcileInProgress();
  },
  onSurveyFetch: fetchWithEarlierAnswers,
  onActionTracked: (actionName) => {
    recordCreativeAction(actionName);
    // A key whose time ran out on this page no longer lifts the display rules.
    reconcileInProgress();
  },
  getUnfinishedState,
  // Logout, a user switch or a forced setup: the Pop-up was opened for the user that just left.
  onSurveysClosed: closePopup,
  onUserReset: () => {
    // The Pop-up a logout or user switch called off may start again for whoever comes next.
    forgetPopupTurns();
    forgetInProgress();
  },
  // A Pop-up's survey shows inside it (`popup.show`), not in the website survey card.
  sendSurveyShow: (id, props) => {
    startShow(id);
    return sendPopupSurveyShow(id, props);
  },
  // A survey a creative's press opened is not held to its show conditions: the click wins.
  passesShowConditions: (survey, action, stage) =>
    (stage === "beforeShow" && isOpenedByCreative(survey.id)) ||
    (passesShowConditions(survey, action, stage) && passesSkippedRules(survey, action, stage)),
  extendSurveyProps: (props, survey, action) => {
    // On screen again: an earlier close no longer counts, so going to another page doesn't hide it.
    forgetDismissedId(survey.id);
    return extendSurveyProps(props, survey, action);
  },
};
