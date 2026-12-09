"use client";

import { ArrowUpRightIcon, GemIcon } from "lucide-react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import { EXPERIENCE_SUITE_CONTACT_URL } from "@/modules/entitlements/lib/go-links";
import { Button } from "@/modules/ui/components/button";

interface ExperienceSuiteBandProps {
  /** Owners and managers get "Talk to us"; everyone else reads the band without it. */
  readonly showButton: boolean;
}

/**
 * The one place the app pitches the Experience Suite (product decision D4): a band on the self-hosted
 * License page and on Cloud Billing, with "Talk to us". A contract never sees it.
 */
export const ExperienceSuiteBand = ({ showButton }: ExperienceSuiteBandProps) => {
  const { t } = useTranslation();

  return (
    <section
      aria-labelledby="experience-suite-band-title"
      className="flex flex-col items-start justify-between gap-4 rounded-lg border border-slate-300 bg-slate-100 p-8 shadow-xs sm:flex-row sm:items-center">
      <div className="flex items-start gap-4">
        <div className="w-fit shrink-0 rounded-md border border-slate-200 bg-white p-3">
          <GemIcon className="size-6 text-teal-600" aria-hidden="true" />
        </div>
        <div>
          <h3 id="experience-suite-band-title" className="text-xl font-bold text-slate-700">
            {t("workspace.settings.feature_access.experience_suite_title")}
          </h3>
          <p className="mt-2 text-sm text-slate-500">
            {t("workspace.settings.feature_access.experience_suite_description")}
          </p>
        </div>
      </div>
      {showButton && (
        <Button asChild variant="outline" className="shrink-0 bg-white">
          <Link href={EXPERIENCE_SUITE_CONTACT_URL} target="_blank" rel="noopener noreferrer">
            {t("workspace.settings.feature_access.talk_to_us")}
            <ArrowUpRightIcon aria-hidden="true" />
          </Link>
        </Button>
      )}
    </section>
  );
};
