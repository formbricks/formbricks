"use client";

import type { TFunction } from "i18next";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Checkbox } from "@/modules/ui/components/checkbox";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import { Label } from "@/modules/ui/components/label";
import type { TSharedFilterChange } from "../hooks/use-shared-filter-confirm";

type TConfirmTexts = { title: string; description: string; button: string };

const getTexts = (t: TFunction): Record<TSharedFilterChange, TConfirmTexts> => ({
  pin: {
    title: t("workspace.analysis.dashboards.confirm_pin_filter_title"),
    description: t("workspace.analysis.dashboards.confirm_pin_filter_description"),
    button: t("workspace.analysis.dashboards.confirm_pin_filter_button"),
  },
  lock: {
    title: t("workspace.analysis.dashboards.confirm_lock_filter_title"),
    description: t("workspace.analysis.dashboards.confirm_lock_filter_description"),
    button: t("workspace.analysis.dashboards.confirm_lock_filter_button"),
  },
  unshare: {
    title: t("workspace.analysis.dashboards.confirm_unshare_filter_title"),
    description: t("workspace.analysis.dashboards.confirm_unshare_filter_description"),
    button: t("workspace.analysis.dashboards.confirm_unshare_filter_button"),
  },
  remove: {
    title: t("workspace.analysis.dashboards.confirm_remove_filter_title"),
    description: t("workspace.analysis.dashboards.confirm_remove_filter_description"),
    button: t("workspace.analysis.dashboards.confirm_remove_filter_button"),
  },
  change: {
    title: t("workspace.analysis.dashboards.confirm_change_filter_title"),
    description: t("workspace.analysis.dashboards.confirm_change_filter_description"),
    button: t("workspace.analysis.dashboards.confirm_change_filter_button"),
  },
  setDefault: {
    title: t("workspace.analysis.dashboards.confirm_default_filter_title"),
    description: t("workspace.analysis.dashboards.confirm_default_filter_description"),
    button: t("common.table_toolbar.set_as_default"),
  },
});

/** Asks before a filter change that reaches everyone who opens the dashboard, until told not to. */
export const SharedFilterConfirm = ({
  change,
  onConfirm,
  onCancel,
}: Readonly<{
  change: TSharedFilterChange;
  onConfirm: (skipNextTime: boolean) => void;
  onCancel: () => void;
}>) => {
  const { t } = useTranslation();
  const skipId = useId();
  const [skipNextTime, setSkipNextTime] = useState(false);
  const { title, description, button } = getTexts(t)[change];
  return (
    <ConfirmationModal
      open
      setOpen={(next) => {
        if (!(typeof next === "function" ? next(true) : next)) onCancel();
      }}
      title={title}
      wrapTitle
      description={description}
      body={
        <div className="flex items-center gap-2">
          <Checkbox
            id={skipId}
            checked={skipNextTime}
            onCheckedChange={(checked) => setSkipNextTime(checked === true)}
          />
          <Label htmlFor={skipId} className="font-normal">
            {t("workspace.analysis.dashboards.confirm_filter_skip")}
          </Label>
        </div>
      }
      buttonText={button}
      onConfirm={() => onConfirm(skipNextTime)}
    />
  );
};
