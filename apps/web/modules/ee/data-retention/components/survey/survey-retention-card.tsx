"use client";

import { HourglassIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { organizationSettingsPath } from "@/modules/settings/lib/routes";
import { Button } from "@/modules/ui/components/button";
import { EditorPanel } from "@/modules/ui/components/editor-panel";
import { LoadingSpinner } from "@/modules/ui/components/loading-spinner";
import { useSurveyRetention } from "../../hooks/use-survey-retention";
import { formatRetentionDate, getRetentionPolicyLabel, getSurveyRetentionLines } from "../../lib/display";
import type { TSurveyDataRetentionContext } from "../../types";
import { AddExemptionDialog } from "../exemptions/add-exemption-dialog";
import { DataRetentionQueryClientProvider } from "../query-client-provider";

interface SurveyRetentionCardProps {
  surveyId: string;
  surveyName: string;
  context: NonNullable<TSurveyDataRetentionContext>;
}

const SurveyRetentionCardContent = ({
  surveyId,
  surveyName,
  context,
}: Readonly<SurveyRetentionCardProps>) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en-US";
  const [open, setOpen] = useState(false);
  const [isExemptOpen, setIsExemptOpen] = useState(false);
  const { data: retention, isLoading } = useSurveyRetention({ surveyId });

  // Nothing to say, and no card, for a survey no active policy reaches.
  if (!isLoading && !retention?.governed) return null;

  const lines = retention
    ? getSurveyRetentionLines(retention, t, (iso) => formatRetentionDate(iso, locale, context.timeZone))
    : [];

  // The policies that reach the survey, each marked when the survey is exempt from it.
  const summary = retention
    ? retention.policies
        .map((plan) => {
          const policy = getRetentionPolicyLabel(plan.policy, t);
          return plan.exempt ? t("workspace.surveys.edit.card_summary.retention_exempt", { policy }) : policy;
        })
        .join(" · ")
    : t("common.loading");

  return (
    <>
      <EditorPanel
        title={t("workspace.settings.data_retention.title")}
        icon={HourglassIcon}
        open={open}
        onOpenChange={setOpen}
        summary={summary}
        description={t("workspace.settings.data_retention.survey_card_description")}>
        {isLoading ? (
          <LoadingSpinner className="size-4" />
        ) : (
          <ul className="space-y-1 text-sm text-slate-700">
            {lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-3">
          {context.canExempt ? (
            <Button type="button" variant="secondary" size="sm" onClick={() => setIsExemptOpen(true)}>
              {t("workspace.settings.data_retention.exempt_this_survey")}
            </Button>
          ) : null}
          <Link
            href={organizationSettingsPath(context.organizationId, "data-retention/policies")}
            className="text-sm font-medium text-slate-700 underline-offset-2 hover:underline">
            {t("workspace.settings.data_retention.view_policies")}
          </Link>
        </div>
      </EditorPanel>
      {context.canExempt ? (
        <AddExemptionDialog
          organizationId={context.organizationId}
          timeZone={context.timeZone}
          open={isExemptOpen}
          onOpenChange={setIsExemptOpen}
          survey={{ id: surveyId, name: surveyName, workspaceName: "" }}
        />
      ) : null}
    </>
  );
};

/**
 * The survey editor's read-only Data retention card (ENG-3610): one line per active policy with its next
 * date, a link to the policies, and "Exempt this survey" for owners and managers. Reuses the editor's
 * folding `EditorPanel`; no per-survey inputs.
 */
export const SurveyRetentionCard = (props: Readonly<SurveyRetentionCardProps>) => (
  <DataRetentionQueryClientProvider>
    <SurveyRetentionCardContent {...props} />
  </DataRetentionQueryClientProvider>
);
