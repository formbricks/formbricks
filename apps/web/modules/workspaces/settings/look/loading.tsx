"use client";

import { useTranslation } from "react-i18next";
import { SettingsCard } from "@/app/(app)/workspaces/[workspaceId]/settings/components/SettingsCard";
import { cn } from "@/lib/cn";
import { Button } from "@/modules/ui/components/button";
import { Label } from "@/modules/ui/components/label";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { RadioGroup, RadioGroupItem } from "@/modules/ui/components/radio-group";
import { Switch } from "@/modules/ui/components/switch";

export const WorkspaceLookSettingsLoading = () => {
  const { t } = useTranslation();

  const placements = [
    { name: t("common.bottom_right"), value: "bottomRight", disabled: false },
    { name: t("common.top_right"), value: "topRight", disabled: false },
    { name: t("common.top_left"), value: "topLeft", disabled: false },
    { name: t("common.bottom_left"), value: "bottomLeft", disabled: false },
    { name: t("common.centered_modal"), value: "center", disabled: false },
  ];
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

      <SettingsCard
        title="In-app Survey Placement"
        description="Change where surveys will be shown in your web app.">
        <div className="w-full items-center">
          <div className="flex cursor-not-allowed select-none">
            <RadioGroup>
              {placements.map((placement) => (
                <div key={placement.value} className="flex items-center gap-x-2 whitespace-nowrap">
                  <RadioGroupItem
                    className="cursor-not-allowed select-none"
                    id={placement.value}
                    value={placement.value}
                    disabled={placement.disabled}
                  />
                  <Label
                    htmlFor={placement.value}
                    className={cn(
                      placement.disabled ? "cursor-not-allowed text-slate-500" : "text-slate-900"
                    )}>
                    {placement.name}
                  </Label>
                </div>
              ))}
            </RadioGroup>
            <div className="relative ml-8 h-40 w-full rounded-sm bg-slate-200">
              <div className={cn("absolute bottom-3 h-16 w-16 rounded-sm bg-slate-700 sm:right-3")}></div>
            </div>
          </div>
          <Button className="pointer-events-none mt-4 animate-pulse cursor-not-allowed bg-slate-200 select-none">
            {t("common.loading")}
          </Button>
        </div>
      </SettingsCard>

      <SettingsCard
        title="Formbricks Signature"
        description="We love your support but understand if you toggle it off.">
        <div className="w-full items-center">
          <div className="pointer-events-none flex cursor-not-allowed items-center gap-x-2 select-none">
            <Switch id="signature" checked={false} />
            <Label htmlFor="signature">{t("workspace.look.show_powered_by_formbricks")}</Label>
          </div>
        </div>
      </SettingsCard>
    </PageContentWrapper>
  );
};
