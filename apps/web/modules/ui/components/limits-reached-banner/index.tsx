"use client";

import { XIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TOrganization } from "@formbricks/types/organizations";
import { Button } from "@/modules/ui/components/button";
import { UsageMeter } from "@/modules/upsell/components/upsell-parts";

interface LimitsReachedBannerProps {
  readonly organization: TOrganization;
  readonly responseCount: number;
}

export const LimitsReachedBanner = ({ organization, responseCount }: LimitsReachedBannerProps) => {
  const { t } = useTranslation();
  const orgBillingResponseLimit = organization.billing?.limits?.monthly?.responses;
  const isResponseLimitReached = orgBillingResponseLimit !== null && responseCount >= orgBillingResponseLimit;

  const [show, setShow] = useState(true);

  if (show && isResponseLimitReached) {
    return (
      <div
        aria-live="assertive"
        className="pointer-events-none fixed inset-0 z-100 flex min-w-80 items-end px-4 py-6 sm:items-start sm:p-6">
        <div className="flex w-full flex-col items-center gap-y-4 sm:items-end">
          <div className="pointer-events-auto w-full max-w-sm overflow-hidden rounded-lg bg-white shadow-lg ring-1 ring-black/5 transition">
            <div className="relative flex flex-col gap-3 p-4">
              <p className="pr-6 text-sm font-semibold text-slate-900">{t("common.limits_reached")}</p>
              <UsageMeter
                label={t("workspace.settings.billing.responses_this_month")}
                value={t("common.count_of_limit", {
                  count: responseCount.toLocaleString(),
                  limit: (orgBillingResponseLimit ?? 0).toLocaleString(),
                })}
                progress={1}
                tone="warning"
              />
              <p className="text-sm text-slate-600">
                {t("common.you_have_reached_your_monthly_response_limit_of_count", {
                  count: orgBillingResponseLimit,
                })}
              </p>
              <Button asChild size="sm" className="w-fit">
                <Link href={`/organizations/${organization.id}/settings/billing`}>
                  {t("common.see_billing")}
                </Link>
              </Button>
              <button
                type="button"
                className="absolute top-3 right-3 inline-flex rounded-md bg-white text-slate-400 hover:text-slate-500 focus:ring-2 focus:ring-slate-400 focus:outline-hidden"
                onClick={() => setShow(false)}>
                <span className="sr-only">{t("common.close")}</span>
                <XIcon className="size-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return null;
};
