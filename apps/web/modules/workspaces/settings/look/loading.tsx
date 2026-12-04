"use client";

import { useTranslation } from "react-i18next";
import { SettingsCard } from "@/app/(app)/workspaces/[workspaceId]/settings/components/SettingsCard";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";

export const WorkspaceLookSettingsLoading = () => {
  const { t } = useTranslation();

  return (
    <PageContentWrapper>
      <PageHeader pageTitle={t("common.appearance")} />
      <SettingsCard
        title={t("workspace.look.brand_kit")}
        className="max-w-7xl"
        description={t("workspace.look.brand_kit_settings_description")}>
        <div className="flex animate-pulse gap-6">
          <div className="grid w-1/2 grid-cols-2 gap-3">
            {[0, 1].map((index) => (
              <div key={index} className="rounded-xl border border-slate-200 bg-white">
                <div className="h-20 rounded-t-xl border-b border-slate-200 bg-slate-50" />
                <div className="flex items-center gap-2 p-3">
                  <div className="h-4 w-4 rounded-full border border-slate-300" />
                  <div className="h-3 w-24 rounded-full bg-slate-200" />
                </div>
              </div>
            ))}
          </div>
          <div className="grid h-[500px] w-1/2 place-items-center rounded-lg bg-slate-100">
            <p className="text-xl font-semibold text-slate-700">{t("common.loading")}</p>
          </div>
        </div>
      </SettingsCard>
    </PageContentWrapper>
  );
};
