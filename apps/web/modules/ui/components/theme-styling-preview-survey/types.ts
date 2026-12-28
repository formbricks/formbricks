import type { TSurveyType } from "@formbricks/types/surveys/types";

/**
 * What the theme preview shows: the survey as a link or app survey, or the link preview (ENG-7400): the
 * card a chat app unfurls for a shared link and the browser tab. Only callers that pass `linkPreview` offer it.
 */
export type TThemePreviewType = TSurveyType | "linkPreview";
