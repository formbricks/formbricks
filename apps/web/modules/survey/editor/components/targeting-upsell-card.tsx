"use client";

import * as Collapsible from "@radix-ui/react-collapsible";
import { LockIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FeatureUpsellInline, useFeatureAccess } from "@/modules/upsell/components/feature-upsell-context";
import { ProBadge } from "@/modules/upsell/components/upsell-parts";

/**
 * Targeting without Contacts. While Contacts access is "upsell" the card holds the Contacts upsell; when
 * it is hidden there is no card at all (ADR 0100).
 */
export const TargetingUpsellCard = () => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const contactsAccess = useFeatureAccess("contacts");

  if (contactsAccess !== "upsell") return null;

  return (
    <Collapsible.Root
      className="w-full overflow-hidden rounded-lg border border-slate-300 bg-white"
      onOpenChange={setOpen}
      open={open}>
      <Collapsible.CollapsibleTrigger
        asChild
        className="h-full w-full cursor-pointer rounded-lg hover:bg-slate-50">
        <button type="button" className="inline-flex px-4 py-4 text-left">
          <div className="flex items-center pr-5 pl-2">
            <div className="rounded-full border border-slate-300 bg-slate-100 p-1">
              <LockIcon className="size-4 text-slate-500" strokeWidth={3} />
            </div>
          </div>
          <div>
            <div className="flex items-center gap-2">
              <p className="font-semibold text-slate-800">{t("workspace.segments.target_audience")}</p>
              <ProBadge />
            </div>
            <p className="mt-1 text-sm text-slate-500">{t("workspace.segments.pre_segment_users")}</p>
          </div>
        </button>
      </Collapsible.CollapsibleTrigger>
      <Collapsible.CollapsibleContent className="min-w-full overflow-auto">
        <hr className="text-slate-600" />
        <div className="p-4">
          <FeatureUpsellInline
            feature="contacts"
            description={t("workspace.surveys.edit.targeting_upsell_description")}
          />
        </div>
      </Collapsible.CollapsibleContent>
    </Collapsible.Root>
  );
};
