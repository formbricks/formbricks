"use client";

import * as Collapsible from "@radix-ui/react-collapsible";
import { LockIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { FeatureUpsellInline, useFeatureAccess } from "@/modules/upsell/components/feature-upsell-context";
import { ProBadge } from "@/modules/upsell/components/upsell-parts";

// A sample rule for the picture of the segment builder. Data, not copy: attribute keys and values are
// written the way they look in a real directory, so they stay as they are in every language.
const SAMPLE_SEGMENT = "Power users";
const SAMPLE_FILTERS = [
  { key: "country", value: "DE" },
  { key: "plan", value: "business" },
] as const;

/** A read-only field drawn like the segment builder's, for the picture only. */
const SampleField = ({ children, className }: { readonly children: string; readonly className?: string }) => (
  <div
    className={cn(
      "flex h-9 items-center rounded-md border border-slate-200 bg-white px-3 text-sm text-slate-700",
      className
    )}>
    {children}
  </div>
);

/**
 * Targeting without Contacts. While Contacts access is "upsell" the card shows the segment builder as it
 * would be, with a sample rule and switched off, and the upsell under it; when it is hidden there is no
 * card at all (ADR 0100).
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
        <div className="border-t border-slate-200">
          {/* A picture of the builder with a sample rule, not the builder: nothing in it can be reached. */}
          <div inert className="pointer-events-none flex flex-col gap-3 p-4 opacity-60 select-none">
            <div className="flex items-center gap-3">
              <span className="w-16 shrink-0 text-sm font-medium text-slate-700">{t("common.segment")}</span>
              <SampleField className="grow">{SAMPLE_SEGMENT}</SampleField>
            </div>
            {SAMPLE_FILTERS.map((filter, index) => (
              <div key={filter.key} className="flex items-center gap-3">
                <span className="w-16 shrink-0 text-sm text-slate-500">
                  {index === 0 ? t("workspace.segments.where") : t("common.and")}
                </span>
                <SampleField className="w-36">{filter.key}</SampleField>
                <SampleField className="w-20">
                  {t("workspace.surveys.edit.show_conditions.operator_is")}
                </SampleField>
                <SampleField className="grow">{filter.value}</SampleField>
              </div>
            ))}
            <div className="flex items-center gap-1 pl-19 text-sm text-slate-500">
              <PlusIcon className="size-4" aria-hidden="true" />
              {t("common.add_filter")}
            </div>
          </div>
          <FeatureUpsellInline
            feature="contacts"
            variant="footer"
            description={t("workspace.surveys.edit.targeting_upsell_description")}
          />
        </div>
      </Collapsible.CollapsibleContent>
    </Collapsible.Root>
  );
};
