import { getSurveyEditorPath } from "@/modules/survey/lib/open-survey-editor";
import type { TCreativeEditorForm } from "../../../lib/editor-form";
import { getPopupHeldSurveyId } from "../../../lib/popup";
import { getPopupRecontactRule } from "../../../lib/popup-editor";

/** What a Pop-up's Settings tab shows besides the shared panels; `null` for the other types. */
export const getPopupSettings = (
  content: TCreativeEditorForm["content"],
  workspaceId: string,
  popupId: string
) => {
  if (content.type !== "popup") return null;
  const heldSurveyId = getPopupHeldSurveyId(content);
  return {
    workspaceId,
    popupId,
    recontactRule: getPopupRecontactRule(content),
    heldSurveyId,
    surveyHref: heldSurveyId
      ? getSurveyEditorPath({ workspaceId, surveyId: encodeURIComponent(heldSurveyId) })
      : null,
  };
};
