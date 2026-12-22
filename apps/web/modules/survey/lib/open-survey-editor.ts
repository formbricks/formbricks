"use client";

import { useRouter } from "next/navigation";
import { useCallback } from "react";
import { isPageHeld, openAsNewPage } from "@/lib/page-navigation";

export interface TSurveyEditorTarget {
  workspaceId: string;
  surveyId: string;
  /** `cx`: the editor as the last step of onboarding. */
  mode?: "cx";
}

/**
 * The survey editor's path. Go there with `useOpenSurveyEditor` or `SurveyEditorLink`, not with a plain
 * `<Link>` or `router.push`: only the editor's own Content-Security-Policy lets its preview embed the
 * Cal.com host a survey sets, so the editor has to load as a new page.
 */
export const getSurveyEditorPath = ({ workspaceId, surveyId, mode }: TSurveyEditorTarget): string => {
  const path = `/workspaces/${workspaceId}/surveys/${surveyId}/edit`;
  return mode ? `${path}?mode=${mode}` : path;
};

/**
 * Returns the function that opens the survey editor as a new page. While work holds this page (a response
 * export runs), it opens inside the app instead: keeping that work matters more than a preview's embed.
 */
export const useOpenSurveyEditor = (): ((target: TSurveyEditorTarget) => void) => {
  const router = useRouter();
  return useCallback(
    (target) => {
      const path = getSurveyEditorPath(target);
      if (isPageHeld()) router.push(path);
      else openAsNewPage(path);
    },
    [router]
  );
};
