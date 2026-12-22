"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { useEmbeddedDataUsage } from "@/modules/embedded-data/hooks/use-embedded-data";
import { SurveyEditorLink } from "@/modules/survey/components/survey-editor-link";
import { Popover, PopoverContent, PopoverTrigger } from "@/modules/ui/components/popover";
import { getSurveyStatusLabel } from "../lib/field-labels";
import { getUsageLabel } from "../lib/library-field";
import { HiddenSurveysItem } from "./hidden-surveys-item";

interface FieldUsageCellProps {
  fieldId: string;
  workspaceId: string;
  surveyCount: number;
}

/**
 * The "Used in" cell: a count, and for a field that is used, a popover naming the surveys the reader
 * can see and counting the Restricted ones they cannot (ENG-6811).
 *
 * The names are fetched when the popover opens rather than with the list. The list query already
 * counts the links, which is what the cell reads; loading every survey name for every row would pay
 * for a panel most rows never open.
 *
 * Once loaded they stay in the query cache until a library write on this page drops them (see
 * `useLibraryWrite`), so a popover reopened after a refused delete names the surveys as they are now.
 *
 * **The whole cell is the control, whichever answer it gives.** The trigger fills its cell rather
 * than hugging its text, so the gap beside "2 surveys" opens the popover like the words do; and an
 * unused row renders no trigger at all and stops nothing, so clicking "Not used" opens the field for
 * editing exactly as clicking anywhere else on that row does.
 */
export const FieldUsageCell = ({ fieldId, workspaceId, surveyCount }: Readonly<FieldUsageCellProps>) => {
  const { t } = useTranslation();
  // Fetched the first time the popover opens, then kept in the query cache like any other read.
  const [isRequested, setIsRequested] = useState(false);
  const { data: usage, error, isFetching, refetch } = useEmbeddedDataUsage(fieldId, { enabled: isRequested });
  const label = getUsageLabel(surveyCount);

  if (label.kind === "unused") {
    // `block`, so the span covers the cell it is given: the row's own click handler is what a click
    // anywhere in here reaches, and a dead patch in the middle of a clickable row is the bug.
    return <span className="block text-slate-500">{t("workspace.embedded_data.not_used")}</span>;
  }

  const text = t("workspace.embedded_data.used_in_surveys", { count: label.count });

  const renderBody = () => {
    // A retry after a failed load shows "Loading" while it runs, not the old error.
    if (error && !isFetching) {
      return (
        <p className="text-sm text-error">
          {getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again"))}
        </p>
      );
    }
    if (!usage || (error && isFetching))
      return <p className="text-sm text-slate-500">{t("common.loading")}</p>;
    // A successful empty answer is reachable: `surveyCount` is as old as the page, so the last
    // linking survey may have been deleted since. Without this the panel renders an empty list.
    if (usage.surveys.length === 0 && usage.hiddenSurveyCount === 0)
      return <p className="text-sm text-slate-500">{t("workspace.embedded_data.not_used")}</p>;

    return (
      <ul className="flex flex-col gap-2">
        {usage.surveys.map((survey) => (
          <li key={survey.id} className="flex items-center justify-between gap-3">
            <SurveyEditorLink
              workspaceId={workspaceId}
              surveyId={survey.id}
              className="truncate text-sm text-slate-800 underline underline-offset-2 hover:text-slate-900">
              {survey.name}
            </SurveyEditorLink>
            <span className="shrink-0 text-xs text-slate-500">{getSurveyStatusLabel(survey.status, t)}</span>
          </li>
        ))}
        <HiddenSurveysItem count={usage.hiddenSurveyCount} />
      </ul>
    );
  };

  return (
    <Popover
      onOpenChange={(open) => {
        if (!open) return;
        setIsRequested(true);
        // A failed load is not cached as the answer: reopening asks again.
        if (error) void refetch();
      }}>
      <PopoverTrigger
        // The row behind this one opens the edit dialog. Stopping the click here and on the panel
        // rather than on the column keeps that suppression to the parts of the cell that have
        // something else to do with it.
        onClick={(event) => event.stopPropagation()}
        className="-m-1 flex w-full cursor-pointer items-center rounded-sm p-1 text-left text-sm text-slate-800 underline underline-offset-2 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:outline-hidden">
        {text}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-72 shadow-lg"
        // Radix portals the panel to `body`, but React still bubbles its clicks through the component
        // tree to the row behind the cell, so a survey link or a status label in here would open the
        // edit dialog over the popover.
        onClick={(event) => event.stopPropagation()}>
        {renderBody()}
      </PopoverContent>
    </Popover>
  );
};
