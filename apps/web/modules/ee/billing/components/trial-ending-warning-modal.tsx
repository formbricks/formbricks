"use client";

import { ClockIcon, XCircleIcon } from "lucide-react";
import Link from "next/link";
import posthog from "posthog-js";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/modules/ui/components/dialog";

const COOKIE_MAX_AGE = 60 * 60 * 24 * 7; // 7 days — long enough to outlive the trial's final days

interface TrialEndingWarningModalProps {
  readonly daysRemaining: number;
  readonly billingHref: string;
  /** The trial ends on Hobby on Stripe's side; only then may the copy promise no charge. */
  readonly endsOnHobby: boolean;
  /** The responses a month the trialed plan includes (a legacy trial keeps its own); null when unlimited. */
  readonly includedResponses: number | null;
}

export const TrialEndingWarningModal = ({
  daysRemaining,
  billingHref,
  endsOnHobby,
  includedResponses,
}: TrialEndingWarningModalProps) => {
  const { t, i18n } = useTranslation();
  // The app language, as the billing page formats its numbers; never the browser default.
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en-US";
  // The server renders this only when the warning is due, so it opens on its first paint.
  const [open, setOpen] = useState(true);

  useEffect(() => {
    document.cookie = `trial_ending_shown_${daysRemaining}=true; path=/; max-age=${COOKIE_MAX_AGE}; SameSite=Lax`;
    posthog.capture("trial_ending_warning_shown", { days_remaining: daysRemaining });
  }, [daysRemaining]);

  const handleDismiss = () => {
    setOpen(false);
  };

  const isLastDay = daysRemaining <= 1;

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) handleDismiss();
      }}>
      <DialogContent width="narrow">
        <div className="flex flex-col items-center gap-4 px-2 py-4 text-center">
          <div className="flex flex-col items-center gap-3">
            <div className={`rounded-full p-3 ${isLastDay ? "bg-red-50" : "bg-amber-50"}`}>
              <ClockIcon
                className={`size-7 ${isLastDay ? "text-red-500" : "text-amber-500"}`}
                strokeWidth={1.5}
              />
            </div>

            <div className="space-y-1.5">
              <DialogTitle className="text-lg font-semibold text-slate-900">
                {t("workspace.settings.billing.trial_ending_title", { count: daysRemaining })}
              </DialogTitle>
              <DialogDescription>
                {endsOnHobby
                  ? t("workspace.settings.billing.trial_ending_description")
                  : t("workspace.settings.billing.trial_ending_description_upgrade")}
              </DialogDescription>
            </div>
          </div>

          <ul className="w-full space-y-1.5 text-left">
            {includedResponses !== null && (
              <li className="flex items-center gap-2 text-sm text-slate-700">
                <XCircleIcon className="size-3.5 shrink-0 text-primary" />
                <span>
                  <span className="text-slate-400 line-through">
                    {includedResponses.toLocaleString(locale)}
                  </span>{" "}
                  <span aria-hidden="true">→</span>{" "}
                  {t("workspace.settings.billing.free_confirm_feature_responses")}
                </span>
              </li>
            )}
            {[
              t("workspace.settings.billing.free_confirm_feature_branding"),
              t("workspace.settings.billing.free_confirm_feature_contacts"),
              t("workspace.settings.billing.free_confirm_feature_ai"),
            ].map((item) => (
              <li key={item} className="flex items-center gap-2 text-sm text-slate-700">
                <XCircleIcon className="size-3.5 shrink-0 text-primary" />
                <span className="text-slate-400 line-through">{item}</span>
              </li>
            ))}
          </ul>

          {/* Equal-width columns sized to the longer label, centred; stacked with Upgrade first on mobile. */}
          <div className="grid w-full grid-cols-1 gap-2 sm:w-auto sm:grid-cols-2">
            <Button
              variant="secondary"
              onClick={() => {
                posthog.capture("trial_ending_warning_cta_clicked", {
                  days_remaining: daysRemaining,
                  cta: "remind_me_later",
                });
                handleDismiss();
              }}>
              {t("workspace.settings.billing.trial_warning_remind_me_later")}
            </Button>
            <Button
              asChild
              className="order-first sm:order-none"
              onClick={() => {
                posthog.capture("trial_ending_warning_cta_clicked", {
                  days_remaining: daysRemaining,
                  cta: "upgrade",
                });
                handleDismiss();
              }}>
              <Link href={billingHref}>{t("workspace.settings.billing.trial_ending_upgrade")}</Link>
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
