"use client";

import { InboxIcon, MessageSquareTextIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TSurveyElementSummaryHiddenFields } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { useWorkspace } from "@/app/(app)/workspaces/[workspaceId]/context/workspace-context";
import { Button } from "@/modules/ui/components/button";
import { EmptyState } from "@/modules/ui/components/empty-state";
import { useTimeSince } from "@/modules/ui/hooks/use-time-since";
import { SummaryResponseContact } from "./SummaryResponseContact";

interface HiddenFieldsSummaryProps {
  readonly elementSummary: TSurveyElementSummaryHiddenFields;
  readonly locale: TUserLocale;
}

export const HiddenFieldsSummary = ({ elementSummary, locale }: HiddenFieldsSummaryProps) => {
  const [visibleResponses, setVisibleResponses] = useState(10);
  const { t } = useTranslation();
  const timeSince = useTimeSince();
  const { workspace } = useWorkspace();
  const handleLoadMore = () => {
    // Increase the number of visible responses by 10, not exceeding the total number of responses
    setVisibleResponses((prevVisibleResponses) =>
      Math.min(prevVisibleResponses + 10, elementSummary.samples.length)
    );
  };
  return (
    <div className="rounded-xl border border-slate-200 bg-white shadow-xs">
      <div className="space-y-2 px-4 pt-6 pb-5 md:px-6">
        <div className={"align-center flex justify-between gap-4"}>
          <h3 className="pb-1 text-lg font-semibold text-slate-900 md:text-xl">{elementSummary.label}</h3>
        </div>

        <div className="flex gap-x-2 text-xs font-semibold text-slate-600 md:text-sm">
          <div className="flex items-center rounded-lg bg-slate-100 p-2">
            <MessageSquareTextIcon className="mr-2 size-4" />
            Hidden Field
          </div>
          <div className="flex items-center rounded-lg bg-slate-100 p-2">
            <InboxIcon className="mr-2 size-4" />
            {t("common.count_responses", { count: elementSummary.responseCount })}
          </div>
        </div>
      </div>
      <div className="rounded-b-lg bg-white">
        <div className="grid h-10 grid-cols-4 items-center border-y border-slate-200 bg-slate-100 text-sm font-bold text-slate-600">
          <div className="pl-4 md:pl-6">{t("common.user")}</div>
          <div className="col-span-2 pl-4 md:pl-6">{t("common.response")}</div>
          <div className="px-4 md:px-6">{t("common.time")}</div>
        </div>
        {elementSummary.samples.length === 0 ? (
          <div className="p-8">
            <EmptyState text={t("workspace.surveys.summary.no_responses_found")} variant="simple" />
          </div>
        ) : (
          elementSummary.samples.slice(0, visibleResponses).map((response, idx) => (
            <div
              key={`${response.value}-${idx}`}
              className="grid grid-cols-4 items-center border-b border-slate-100 py-2 text-sm text-slate-800 md:text-base">
              <div className="pl-4 md:pl-6">
                <SummaryResponseContact
                  contact={response.contact}
                  contactAttributes={response.contactAttributes}
                  workspaceId={workspace?.id}
                />
              </div>
              <div className="ph-no-capture col-span-2 pl-6 font-semibold whitespace-pre-wrap">
                {response.value}
              </div>
              <div className="px-4 text-slate-500 md:px-6">
                {timeSince(new Date(response.updatedAt).toISOString(), locale)}
              </div>
            </div>
          ))
        )}
        {elementSummary.samples.length > 0 && visibleResponses < elementSummary.samples.length && (
          <div className="flex justify-center py-4">
            <Button onClick={handleLoadMore} variant="secondary" size="sm">
              {t("common.load_more")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
};
