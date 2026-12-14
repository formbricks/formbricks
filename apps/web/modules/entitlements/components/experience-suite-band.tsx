"use client";

import { ArrowUpRightIcon, GemIcon } from "lucide-react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import { PlanCardIcon, PlanCardShell } from "@/modules/entitlements/components/plan-card";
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
    <PlanCardShell
      aria-labelledby="experience-suite-band-title"
      className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
      <div className="flex items-start gap-4">
        <PlanCardIcon className="shrink-0">
          <GemIcon className="size-6 text-teal-600" aria-hidden="true" />
        </PlanCardIcon>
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
    </PlanCardShell>
  );
};
