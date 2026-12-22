import { NEXT_BASE_PATH } from "@/lib/env-client";

export interface TSurveyEditorTarget {
  workspaceId: string;
  surveyId: string;
  /** `cx`: the editor as the last step of onboarding. */
  mode?: "cx";
}

/**
 * The survey editor's URL, for a plain `<a>`. Not for `<Link>` or `router.push`: a page keeps the
 * Content-Security-Policy it was loaded with, and only the editor's own lets its preview embed the Cal.com
 * host a survey sets (`lib/csp/content-security-policy.ts`), so the editor has to load as a new page.
 */
export const getSurveyEditorUrl = ({ workspaceId, surveyId, mode }: TSurveyEditorTarget): string => {
  const path = `${NEXT_BASE_PATH}/workspaces/${workspaceId}/surveys/${surveyId}/edit`;
  return mode ? `${path}?mode=${mode}` : path;
};

/** Opens the survey editor as a new page, see `getSurveyEditorUrl`. */
export const openSurveyEditor = (target: TSurveyEditorTarget): void => {
  // Going back can restore this page as it was left, with its dialog still waiting for the editor.
  window.addEventListener("pageshow", (event) => event.persisted && window.location.reload(), { once: true });
  window.location.assign(getSurveyEditorUrl(target));
};
