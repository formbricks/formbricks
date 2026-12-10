"use client";

import Link from "next/link";
import posthog from "posthog-js";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/modules/ui/components/dialog";
import { ProBadge, UsageMeter } from "@/modules/upsell/components/upsell-parts";
import { type TResponseWarning, getResponseWarningCookieName } from "../lib/cloud-plan";

const COOKIE_MAX_AGE = 60 * 60 * 24 * 30; // 30 days

interface TrialResponseWarningModalProps {
  readonly warning: TResponseWarning;
  readonly billingHref: string;
  readonly responseCount: number;
}

// Warns a Free organization at 80% of its included responses and at the limit. Surveys keep collecting
// responses past the limit; the warning only points to a plan with more.
export const TrialResponseWarningModal = ({
  warning,
  billingHref,
  responseCount,
}: TrialResponseWarningModalProps) => {
  const { threshold, limit } = warning;
  const { t, i18n } = useTranslation();
  // The app language, as the billing page formats its numbers; never the browser default.
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en-US";
  // The server renders this only when the warning is due, so it opens on its first paint.
  const [open, setOpen] = useState(true);

  useEffect(() => {
    document.cookie = `${getResponseWarningCookieName(threshold)}=true; path=/; max-age=${COOKIE_MAX_AGE}; SameSite=Lax`;
    posthog.capture("trial_response_warning_shown", {
      threshold,
      response_count: responseCount,
      response_limit: limit,
    });
  }, [threshold, responseCount, limit]);

  const handleDismiss = () => {
    setOpen(false);
  };

  const isLimitReached = threshold === "limit_reached";
  const counts = { count: responseCount.toLocaleString(locale), limit: limit.toLocaleString(locale) };

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) handleDismiss();
      }}>
      <DialogContent width="narrow" className="p-8">
        <div className="flex flex-col gap-5">
          <div className="flex flex-col items-start gap-3">
            <ProBadge />
            <DialogTitle className="text-xl leading-7 font-semibold text-slate-900">
              {isLimitReached
                ? t("workspace.settings.billing.response_warning_limit_reached_title")
                : t("workspace.settings.billing.response_warning_80_percent_title")}
            </DialogTitle>
          </div>
          <UsageMeter
            label={t("workspace.settings.billing.responses_this_month")}
            value={t("common.count_of_limit", counts)}
            progress={limit > 0 ? responseCount / limit : 1}
            tone="warning"
          />
          <DialogDescription className="text-sm leading-6 text-slate-600">
            {isLimitReached
              ? t("workspace.settings.billing.response_warning_limit_reached_description", counts)
              : t("workspace.settings.billing.response_warning_80_percent_description", counts)}
          </DialogDescription>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              asChild
              onClick={() => {
                posthog.capture("trial_response_warning_cta_clicked", {
                  threshold,
                  cta: "add_payment_method",
                });
                handleDismiss();
              }}>
              <Link href={billingHref}>{t("common.upgrade_to_pro")}</Link>
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                posthog.capture("trial_response_warning_cta_clicked", {
                  threshold,
                  cta: "remind_me_later",
                });
                handleDismiss();
              }}>
              {t("workspace.settings.billing.trial_warning_remind_me_later")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
