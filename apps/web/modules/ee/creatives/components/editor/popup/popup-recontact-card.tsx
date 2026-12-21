"use client";

import { ArrowUpRightIcon, RepeatIcon } from "lucide-react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import type { TPopupRecontactRule } from "../../../lib/popup-editor";
import { EditorPanel } from "../editor-primitives";

/**
 * A Pop-up's Recontact options (PRO-320): read-only, as a Pop-up has no recontact setting of its own. It
 * says what decides how often it shows: a press on the creative that opens it, the recontact options of the
 * survey it holds, else the visit.
 */
export const PopupRecontactCard = ({
  rule,
  surveyHref,
}: Readonly<{
  /** `creative`: only a Feedback button or Banner opens it, so each press shows it. */
  rule: TPopupRecontactRule | "creative";
  /** The held survey's editor, where its Recontact options are; `null` while no survey is picked. */
  surveyHref: string | null;
}>) => {
  const { t } = useTranslation();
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
