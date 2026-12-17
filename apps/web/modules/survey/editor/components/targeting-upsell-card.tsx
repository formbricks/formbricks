"use client";

import { PlusIcon, UsersIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { EditorPanel } from "@/modules/ui/components/editor-panel";
import { FeatureUpsellInline, useFeatureAccess } from "@/modules/upsell/components/feature-upsell-context";
import { PreviewField, PreviewPicture, ProBadge } from "@/modules/upsell/components/upsell-parts";

// A sample rule for the picture of the segment builder. Data, not copy: attribute keys and values are
// written the way they look in a real directory, so they stay as they are in every language.
const SAMPLE_SEGMENT = "Power users";
const SAMPLE_FILTERS = [
  { key: "country", value: "DE" },
  { key: "plan", value: "business" },
] as const;

/**
 * Targeting without Contacts. While Contacts access is "upsell" the card shows the segment builder as it
 * would be, with a sample rule and switched off, and the upsell under it; when it is hidden there is no
 * card at all (ADR 0103).
 */
export const TargetingUpsellCard = () => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const contactsAccess = useFeatureAccess("contacts");

  if (contactsAccess !== "upsell") return null;

  return (
    <EditorPanel
      title={t("workspace.segments.target_audience")}
      icon={UsersIcon}
      badge={<ProBadge />}
      open={open}
      onOpenChange={setOpen}
      // Without targeting the survey reaches every visitor its trigger fires for.
      summary={t("workspace.surveys.edit.card_summary.everyone")}
      description={t("workspace.segments.pre_segment_users")}>
      <div className="-mx-5 -mb-5 overflow-hidden rounded-b-xl border-t border-slate-200">
        {/* A picture of the builder with a sample rule, not the builder: nothing in it can be reached. */}
        <PreviewPicture className="flex flex-col gap-3 p-4">
          <div className="flex items-center gap-3">
            <span className="w-16 shrink-0 text-sm font-medium text-slate-700">{t("common.segment")}</span>
            <PreviewField className="grow">{SAMPLE_SEGMENT}</PreviewField>
          </div>
          {SAMPLE_FILTERS.map((filter, index) => (
            <div key={filter.key} className="flex items-center gap-3">
              <span className="w-16 shrink-0 text-sm text-slate-500">
                {index === 0 ? t("workspace.segments.where") : t("common.and")}
              </span>
              <PreviewField className="w-36">{filter.key}</PreviewField>
              <PreviewField className="w-20">
                {t("workspace.surveys.edit.show_conditions.operator_is")}
              </PreviewField>
              <PreviewField className="grow">{filter.value}</PreviewField>
            </div>
          ))}
          <div className="flex items-center gap-1 pl-19 text-sm text-slate-500">
            <PlusIcon className="size-4" aria-hidden="true" />
            {t("common.add_filter")}
          </div>
        </PreviewPicture>
        <FeatureUpsellInline
          feature="contacts"
          variant="footer"
          description={t("workspace.surveys.edit.targeting_upsell_description")}
        />
      </div>
    </EditorPanel>
  );
};
