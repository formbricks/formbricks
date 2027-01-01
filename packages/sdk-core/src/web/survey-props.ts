import type { TSurveyProps } from "@/bridge/types";
import { Config } from "@/lib/common/config";
import { getActiveState } from "@/lib/workspace/active-state";
import type { TWorkspaceStateSettings, TWorkspaceStateSurvey } from "@/types/config";
import { takeCreativeOpener } from "@/web/creatives";
import { getFinishLaterProps } from "@/web/finish-later";
import { getOpeningPopupId } from "@/web/popups";
import { getVisitSnapshot } from "@/web/visit-store";

/**
 * Page font (ENG-3864): whether the survey renders in the page's font. A workspace Look & Feel setting;
 * a survey whose own styling applies overrides it, unless that styling predates the setting.
 */
export const getPageFont = (settings: TWorkspaceStateSettings, survey: TWorkspaceStateSurvey): boolean => {
  const surveyStyling =
    settings.styling.allowStyleOverwrite && survey.styling?.overwriteThemeStyling ? survey.styling : null;
  return (surveyStyling?.pageFont ?? settings.styling.pageFont) === true;
};

/**
 * The props only the web renderer takes, as the old JS Core passed them (`renderWidget`). The web shell
 * loads reCAPTCHA and hands the renderer its token getter; SDK Core decides whether spam protection
 * applies.
 */
export const extendSurveyProps = (
  props: TSurveyProps,
  survey: TWorkspaceStateSurvey,
  action: string | undefined
): TSurveyProps => {
  const { settings, recaptchaSiteKey } = getActiveState(Config.getInstance().get()).data;
  const popupId = getOpeningPopupId();
  const pressedBy = popupId ? undefined : takeCreativeOpener(survey.id);
  return {
    ...props,
    // Sent as the response's `meta.action`.
    action,
    // Sent with the display and the response, so both record the creative (ENG-4001): the one pressed to
    // open it, or the Pop-up that holds it.
    creativeId: popupId ?? pressedBy,
    // The visitor asked for a survey a press opened, so it takes the focus, overlay or not: a keyboard
    // visitor lands in it, also when the press was a Pop-up's Button and the Pop-up is gone. A survey
    // that opens by itself without an overlay leaves the focus on the page (the renderer's default).
    ...(pressedBy ? { autoFocus: true } : {}),
    // The visit at the moment the survey shows (ENG-3876), saved as the response's visit fields.
    visit: getVisitSnapshot() ?? undefined,
    // Only the web SDK passes it: an app survey on a web page is the one with a page font to take.
    pageFont: getPageFont(settings, survey),
    ...getFinishLaterProps(survey, props.hiddenFieldsRecord),
    recaptchaSiteKey,
    isSpamProtectionEnabled: Boolean(recaptchaSiteKey && survey.recaptcha?.enabled),
  };
};
