"use client";

import { LockIcon, PinIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

/**
 * An editor's pin in the toolbar: put the filters they have set on the dashboard as Open filters. Locked,
 * with the reason, while every one of them is "is set" or "is not set", which has no value to pick.
 */
export const PinFiltersButton = ({
  hasPinnable,
  isSaving,
  onClick,
}: Readonly<{ hasPinnable: boolean; isSaving: boolean; onClick: () => void }>) => {
  const { t } = useTranslation();
  return (
    <TooltipRenderer
      focusableTrigger={!hasPinnable}
      tooltipContent={
        hasPinnable
          ? t("workspace.analysis.dashboards.pin_filters_tooltip")
          : t("workspace.analysis.dashboards.pin_filters_needs_values")
      }>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        loading={isSaving}
        disabled={!hasPinnable}
        onClick={onClick}>
        {hasPinnable ? <PinIcon /> : <LockIcon />}
        {t("workspace.analysis.dashboards.pin_filters")}
      </Button>
    </TooltipRenderer>
  );
};
