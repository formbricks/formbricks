"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowUpRightIcon, RepeatIcon } from "lucide-react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import { formatRecontactOptions } from "@/modules/survey/editor/lib/recontact-summary-text";
import { getRecontactSummary } from "@/modules/survey/editor/lib/settings-cards";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { popupPreviewSurveyQuery } from "../../../lib/destination-survey-api";
import type { TPopupRecontactRule } from "../../../lib/popup-editor";
import { EditorPanel } from "../editor-primitives";

/**
 * A Pop-up's Recontact options (PRO-320): read-only, as a Pop-up has no recontact setting of its own. It
 * says what decides how often it shows: a press on the creative that opens it, the recontact options of the
 * survey it holds, else the visit.
 */
export const PopupRecontactCard = ({
  rule,
  surveyId,
  surveyHref,
}: Readonly<{
  /** `creative`: only a Feedback button or Banner opens it, so each press shows it. */
  rule: TPopupRecontactRule | "creative";
  /** The survey it holds, whose Recontact options it repeats; `null` while no survey is picked. */
  surveyId: string | null;
  /** The held survey's editor, where its Recontact options are; `null` while no survey is picked. */
  surveyHref: string | null;
}>) => {
  const { t } = useTranslation();
  // The survey's own options, as its editor sums them up (the preview already reads this survey).
  const { data: survey } = useQuery({
    ...popupPreviewSurveyQuery(surveyId ?? ""),
    enabled: rule === "survey" && surveyId !== null,
  });
  const surveySummary = survey ? getRecontactSummary(survey, false) : null;
  const texts: Record<TPopupRecontactRule | "creative", string> = {
    creative: t("workspace.creatives.popup.recontact_creative"),
    survey: t("workspace.creatives.popup.recontact_survey"),
    button: t("workspace.creatives.popup.recontact_button"),
    neither: t("workspace.creatives.popup.recontact_neither"),
  };
  return (
    <EditorPanel title={t("workspace.creatives.popup.recontact_options")} icon={RepeatIcon}>
      <Alert variant="info">
        <AlertDescription className="whitespace-normal">{texts[rule]}</AlertDescription>
      </Alert>
      {rule === "survey" && surveySummary?.kind === "options" && (
        <p className="text-sm text-slate-700">
          {t("workspace.creatives.popup.recontact_survey_summary", {
            options: formatRecontactOptions(surveySummary, t),
          })}
        </p>
      )}
      {rule === "survey" && surveyHref && (
        // A new tab, so the edits made here survive.
        <Button asChild size="sm" variant="secondary">
          <Link href={surveyHref} target="_blank" rel="noopener">
            {t("workspace.creatives.popup.open_survey_settings")}
            <ArrowUpRightIcon aria-hidden="true" />
          </Link>
        </Button>
      )}
    </EditorPanel>
  );
};
