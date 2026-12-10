"use client";

import { InfoIcon } from "lucide-react";
import Link from "next/link";
import posthog from "posthog-js";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/modules/ui/components/dialog";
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
      <DialogContent width="narrow">
        <div className="flex flex-col items-center gap-6 px-2 py-4 text-center">
          <div className="flex flex-col items-center gap-3">
            <div className="rounded-full bg-info-background p-3">
              <InfoIcon className="size-7 text-info" strokeWidth={1.5} />
            </div>

            <div className="space-y-1.5">
              <DialogTitle className="text-lg leading-7 font-semibold text-slate-900">
                {isLimitReached
                  ? t("workspace.settings.billing.response_warning_limit_reached_title")
                  : t("workspace.settings.billing.response_warning_80_percent_title")}
              </DialogTitle>
              <DialogDescription>
                {isLimitReached
                  ? t("workspace.settings.billing.response_warning_limit_reached_description", counts)
                  : t("workspace.settings.billing.response_warning_80_percent_description", counts)}
              </DialogDescription>
            </div>
          </div>

          <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:justify-center">
            <Button
              variant="secondary"
              onClick={() => {
                posthog.capture("trial_response_warning_cta_clicked", {
                  threshold,
                  cta: "remind_me_later",
                });
                handleDismiss();
              }}>
              {t("workspace.settings.billing.trial_warning_remind_me_later")}
            </Button>
            <Button
              asChild
              onClick={() => {
                posthog.capture("trial_response_warning_cta_clicked", {
                  threshold,
                  cta: "add_payment_method",
                });
                handleDismiss();
              }}>
              <Link href={billingHref}>
                {t("workspace.settings.billing.trial_warning_add_payment_method")}
              </Link>
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
