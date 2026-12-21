"use client";

import * as Sentry from "@sentry/nextjs";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { isBillingTransportFailure, waitForBillingPlan } from "@/modules/ee/billing/lib/api-client";
import { Button } from "@/modules/ui/components/button";
import { Confetti } from "@/modules/ui/components/confetti";

const BILLING_CONFIRMATION_ORGANIZATION_ID_KEY = "billingConfirmationOrganizationId";
// `scale` is legacy: a Scale Checkout Session opened before the Q4_26 catalog can still return here.
const SYNCABLE_PLANS = ["pro", "scale"] as const;
type TSyncablePlan = (typeof SYNCABLE_PLANS)[number];

const isSyncablePlan = (plan: string | null): plan is TSyncablePlan =>
  plan !== null && (SYNCABLE_PLANS as readonly string[]).includes(plan);

export const ConfirmationPage = () => {
  const { t } = useTranslation();
  const [showConfetti, setShowConfetti] = useState(false);
  const [resolvedOrganizationId, setResolvedOrganizationId] = useState<string | null>(null);
  // Block the back link until Stripe is synced, so returning to billing renders the new plan.
  const [isSyncing, setIsSyncing] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react/set-state-in-effect -- client-only: confetti and the window/sessionStorage reads below run after hydration
    setShowConfetti(true);

    if (globalThis.window === undefined) {
      return undefined;
    }

    // Prefer the organizationId Stripe appends to the return URL so the back link survives a
    // fresh tab / cleared session storage; fall back to session storage otherwise.
    const params = new URLSearchParams(globalThis.window.location.search);
    const urlOrganizationId = params.get("organizationId");
    const storedOrganizationId = globalThis.window.sessionStorage.getItem(
      BILLING_CONFIRMATION_ORGANIZATION_ID_KEY
    );
    // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty organizationId param falls back to the stored one
    const organizationId = urlOrganizationId || storedOrganizationId;
    if (organizationId) {
      setResolvedOrganizationId(organizationId);
    }

    // The read-through sync only refreshes a >5min-stale snapshot, so the fresh post-checkout snapshot
    // still shows the old plan. Force a Stripe sync here (poll until the purchased plan lands) so the
    // billing page renders the new plan on return.
    const plan = params.get("plan");
    if (!organizationId || !isSyncablePlan(plan)) {
      return undefined;
    }

    let cancelled = false;
    setIsSyncing(true);
    // Best-effort: the billing page re-syncs a stale snapshot on its own. A failure here (this poll is
    // long enough to meet a load balancer timeout) must not surface as "try again" under "Upgrade
    // successful" -- a customer who just paid could retry the upgrade -- so it is caught and reported
    // instead of reaching the global unexpected-response notice (ENG-2899).
    void waitForBillingPlan({ organizationId, targetPlan: plan })
      .catch((error: unknown) => {
        // A refusal is the server's answer, as the action's was; only a request that got none is reported.
        if (isBillingTransportFailure(error)) Sentry.captureException(error);
      })
      .finally(() => {
        if (!cancelled) {
          setIsSyncing(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const billingHref = resolvedOrganizationId
    ? `/organizations/${resolvedOrganizationId}/settings/billing`
    : "/";

  return (
    <div className="h-full w-full">
      {showConfetti && <Confetti />}
      <div className="mx-auto max-w-sm py-8 sm:px-6 lg:px-8">
        <div className="my-6 sm:flex-auto">
          <h1 className="text-center text-xl font-semibold text-slate-900">
            {t("billing_confirmation.upgrade_successful")}
          </h1>
          <p className="mt-2 text-center text-sm text-slate-700">
            {t("billing_confirmation.thanks_for_upgrading")}
          </p>
        </div>
        {isSyncing ? (
          <Button loading disabled className="w-full justify-center">
            {t("billing_confirmation.back_to_billing_overview")}
          </Button>
        ) : (
          <Button asChild className="w-full justify-center">
            {/* Full-document navigation (not next/link): a client transition would serve the billing
                page's prefetched RSC from before checkout, still showing the old plan. A full load
                re-renders it fresh with the upgraded plan. */}
            <a href={billingHref}>{t("billing_confirmation.back_to_billing_overview")}</a>
          </Button>
        )}
      </div>
    </div>
  );
};
