"use client";

import { useTranslation } from "react-i18next";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";

export const TeamsLoading = () => {
  const { t } = useTranslation();

  return (
    <PageContentWrapper>
      <PageHeader pageTitle={t("common.team_access")} />
      <div className="p-4">
        <div className="mb-4">
          <div className="h-6 w-1/3 animate-pulse rounded-sm bg-slate-200" />
        </div>
        <div className="space-y-4">
          {[...Array<undefined>(3)].map((_, idx) => (
            <div
              key={`team-skeleton-${idx}`}
              className="flex animate-pulse items-center gap-x-4 rounded-sm border border-slate-200 p-4">
              <div className="size-10 rounded-full bg-slate-300" />
              <div className="flex-1 space-y-2">
                <div className="h-4 w-3/4 rounded-sm bg-slate-200" />
                <div className="h-4 w-1/2 rounded-sm bg-slate-200" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </PageContentWrapper>
  );
};
