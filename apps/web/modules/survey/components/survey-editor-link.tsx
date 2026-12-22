"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import {
  type TSurveyEditorTarget,
  getSurveyEditorPath,
  useOpenSurveyEditor,
} from "@/modules/survey/lib/open-survey-editor";

type SurveyEditorLinkProps = Omit<ComponentProps<typeof Link>, "href" | "onNavigate" | "prefetch"> &
  TSurveyEditorTarget;

/** A link to the survey editor that opens it as `useOpenSurveyEditor` does. */
export const SurveyEditorLink = ({
  workspaceId,
  surveyId,
  mode,
  ...linkProps
}: Readonly<SurveyEditorLinkProps>) => {
  const openSurveyEditor = useOpenSurveyEditor();
  const target = { workspaceId, surveyId, mode };

  return (
    <Link
      {...linkProps}
      href={getSurveyEditorPath(target)}
      // A page load reads nothing the router prefetched.
      prefetch={false}
      onNavigate={(event) => {
        event.preventDefault();
        openSurveyEditor(target);
      }}
    />
  );
};
