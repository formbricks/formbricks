"use client";

import * as Sentry from "@sentry/nextjs";
import { type PaymentIntent, type StripeError, type Stripe as StripeJs, loadStripe } from "@stripe/stripe-js";
import type { TFunction } from "i18next";
import { CheckIcon } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import posthog from "posthog-js";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "react-hot-toast";
import { Trans, useTranslation } from "react-i18next";
import formbricks from "@formbricks/js";
import {
  type TCloudBillingInterval,
  type TOrganization,
  type TOrganizationStripePendingChange,
  type TOrganizationStripeSubscriptionStatus,
} from "@formbricks/types/organizations";
import { SettingsCard } from "@/app/(app)/workspaces/[workspaceId]/settings/components/SettingsCard";
import {
  getFreeDowngradeChurnSignal,
  markChurnSurveyPending,
  trackSubscriptionCancelled,
} from "@/lib/churn-survey";
import { cn } from "@/lib/cn";
import { formatDateForDisplay } from "@/lib/utils/datetime";
import { Alert, AlertButton, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
import { Badge } from "@/modules/ui/components/badge";
import { Button } from "@/modules/ui/components/button";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import { getActionErrorMessage, getUpgradeConfirmationErrorMessage } from "../lib/action-error-message";
import {
  changeBillingPlan,
  createBillingPortalSession,
  createPlanCheckoutSession,
  createSetupCheckoutSession,
  finalizeSetupCheckoutUpgrade,
  getBillingErrorReason,
  getUpgradeChargePreview,
  isBillingTransportFailure,
  newBillingIntentKey,
  reportUpgradePaymentIssue,
  retryStripeSetup as requestStripeSetupRetry,
  startProTrial,
  undoPendingPlanChange,
  waitForBillingPaymentMethod,
  waitForBillingPlan,
} from "../lib/api-client";
import type { TBillingPageView } from "../lib/billing-page-view";
import type { TCloudBillingDisplayPlan, TLegacyCloudPlan } from "../lib/cloud-plan";
import type { TProPlanShortfall } from "../lib/pro-plan-shortfall";
import { isResponseOverageBilledAboveLimit } from "../lib/response-pricing-tiers";
import { runSetupCheckoutUpgrade } from "../lib/setup-checkout-upgrade";
import type {
  TStripeBillingCatalogDisplay,
  TStripeBillingCatalogDisplayItem,
} from "../lib/stripe-billing-catalog";
import { LegacySwitchModal } from "./legacy-switch-modal";
import { PlanComparisonTable, type TPlanColumn } from "./plan-comparison";
import { PlanResponseFeature } from "./response-pricing-tooltip";
import { ResponseUsageDetails } from "./response-usage-details";
import { TrialAlert } from "./trial-alert";
import { UsageCard } from "./usage-card";

const BILLING_CONFIRMATION_ORGANIZATION_ID_KEY = "billingConfirmationOrganizationId";
const BILLING_PENDING_UPGRADE_PLAN_KEY = "billingPendingUpgradePlan";
const BILLING_PENDING_UPGRADE_INTERVAL_KEY = "billingPendingUpgradeInterval";
// Hands the post-upgrade success toast across the full reload the finalize path does to render the
// synced plan.
const BILLING_UPGRADE_RESULT_KEY = "billingUpgradeResult";

// The plan lands in our DB via an async Stripe webhook, not instantly. Poll a force-sync until it
// reflects so we can render without a manual refresh; bounded so a stuck upgrade doesn't spin forever.
const UPGRADE_SYNC_POLL_INTERVAL_MS = 1500;
const UPGRADE_SYNC_POLL_TIMEOUT_MS = 45000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Stripe.js is loaded lazily and memoized across renders (one publishable key per deploy).
let stripeJsPromise: Promise<StripeJs | null> | null = null;
const getStripeJs = (publishableKey: string): Promise<StripeJs | null> =>
  (stripeJsPromise ??= loadStripe(publishableKey));

type TDisplayPlan = TCloudBillingDisplayPlan;
// The plans of the current catalog this page sells.
type TStandardPlan = "free" | "pro";

interface PricingTableProps {
  readonly userId: string;
  readonly organization: TOrganization;
  readonly responseCount: number;
  readonly workspaceCount: number;
  readonly workflowRunCount: number;
  readonly isPlanComparison: boolean;
  readonly usageCycleStart: Date;
  readonly usageCycleEnd: Date;
  /** Owners and managers: only they see the page's buttons. */
  readonly canManage: boolean;
  /** What this organization's Billing shows (ENG-7853): plan picker, trial, legacy warning. */
  readonly view: TBillingPageView;
  /** What the legacy plan has that Pro lacks, for the warning before it switches; null when not legacy. */
  readonly proPlanShortfall: TProPlanShortfall | null;
  /** Cards about the current plan's add-ons, shown under the plan and usage (ENG-7576: extra workspaces). */
  readonly planAddOns?: ReactNode;
  /** How long the Pro trial runs, for "Start a 7-day trial". */
  readonly proTrialDays: number;
  readonly currentCloudPlan: TDisplayPlan;
  /** The legacy plan behind the display plan: Hobby (shown as Free), old Pro or Scale. */
  readonly currentLegacyPlan: TLegacyCloudPlan | null;
  readonly currentBillingInterval: TCloudBillingInterval | null;
  readonly currentSubscriptionStatus: TOrganizationStripeSubscriptionStatus | null;
  readonly pendingChange: TOrganizationStripePendingChange | null;
  readonly isStripeSetupIncomplete: boolean;
  readonly trialDaysRemaining: number | null;
  readonly billingCatalog: TStripeBillingCatalogDisplay;
  readonly stripePublishableKey: string | null;
}

const STANDARD_PLAN_LEVEL: Record<TStandardPlan, number> = {
  free: 0,
  pro: 1,
};

// Where the current plan sits against the plans for sale, or null when a switch off it replaces the plan
// (old Pro, custom, unknown). Scale sits above Pro, so a move to Pro or Free waits for the period end.
const getCurrentPlanLevel = (plan: TDisplayPlan, legacyPlan: TLegacyCloudPlan | null): number | null => {
  if (plan === "free" || plan === "pro") return STANDARD_PLAN_LEVEL[plan];
  if (plan === "legacy" && legacyPlan === "scale") return STANDARD_PLAN_LEVEL.pro + 1;
  return null;
};

// Billing-catalog display item for the org's current plan/interval, or null for plans not in the
// standard catalog (custom/unknown). Kept out of the component to avoid a nested ternary and hold the
// component's cognitive complexity down.
const getCurrentPlanCatalogItem = (
  billingCatalog: TStripeBillingCatalogDisplay,
  currentCloudPlan: TDisplayPlan,
  interval: TCloudBillingInterval
): TStripeBillingCatalogDisplayItem | null => {
  if (currentCloudPlan === "free") return billingCatalog.free.monthly;
  if (currentCloudPlan === "pro") return billingCatalog.pro[interval];
  return null;
};

type TPlanLabelInput = TDisplayPlan | "hobby" | "scale";

const getCurrentCloudPlanLabel = (
  plan: TPlanLabelInput,
  t: (key: string, options?: Record<string, string>) => string,
  legacyPlan: TLegacyCloudPlan | null = null
): string => {
  if (plan === "free" || plan === "hobby") return t("workspace.settings.billing.plan_free");
  if (plan === "pro") return t("workspace.settings.billing.plan_pro");
  if (plan === "scale") return t("workspace.settings.billing.plan_scale");
  if (plan === "legacy" && legacyPlan && legacyPlan !== "hobby") {
    return t("workspace.settings.billing.plan_legacy", {
      plan: getCurrentCloudPlanLabel(legacyPlan, t),
    });
  }
  if (plan === "custom") return t("workspace.settings.billing.plan_custom");
  return t("workspace.settings.billing.plan_unknown");
};

const formatMoney = (currency: string, unitAmount: number | null, locale: string) => {
  if (unitAmount == null) {
    return "—";
  }

  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency.toUpperCase(),
    minimumFractionDigits: unitAmount % 100 === 0 ? 0 : 2,
  }).format(unitAmount / 100);
};

type TPlanFeature = { type: "text"; label: string } | { type: "responses"; plan: "pro" };

type TPlanCardData = {
  plan: TStandardPlan;
  interval: TCloudBillingInterval;
  amount: string;
  description: string;
  features: TPlanFeature[];
};

const getPlanPeriodLabel = (
  plan: TStandardPlan,
  interval: TCloudBillingInterval,
  t: (key: string) => string
) => {
  if (plan === "free" || interval === "monthly") {
    return t("workspace.settings.billing.per_month");
  }

  return t("workspace.settings.billing.per_year");
};

const getPlanChangePayload = (plan: TStandardPlan, interval: TCloudBillingInterval) =>
  plan === "free"
    ? {
        targetPlan: "free" as const,
        targetInterval: "monthly" as const,
      }
    : {
        targetPlan: plan,
        targetInterval: interval,
      };

const getPlanChangeSuccessMessage = (
  mode: "immediate" | "scheduled" | undefined,
  t: (key: string) => string
) => {
  if (mode === "scheduled") {
    return t("workspace.settings.billing.plan_change_scheduled");
  }

  return t("workspace.settings.billing.plan_change_applied");
};

const isCurrentPlanSelection = (
  plan: TStandardPlan,
  interval: TCloudBillingInterval,
  currentCloudPlan: TDisplayPlan,
  currentBillingInterval: TCloudBillingInterval | null
) => currentCloudPlan === plan && (plan === "free" || currentBillingInterval === interval);

const canCancelCurrentPaidPlanAtPeriodEnd = (
  plan: TStandardPlan,
  interval: TCloudBillingInterval,
  currentCloudPlan: TDisplayPlan,
  currentBillingInterval: TCloudBillingInterval | null,
  isTrialing: boolean,
  pendingChange: TOrganizationStripePendingChange | null
) =>
  plan !== "free" &&
  // Any trial (with or without a card) selecting its current paid plan is CONVERTING to paid
  // ("Upgrade now"), never cancelling at period end — excluding only no-card trials here let a
  // card-backed "Upgrade now" click fall into cancel-at-period-end, scheduling a Hobby downgrade
  // instead of converting.
  !isTrialing &&
  pendingChange?.targetPlan !== "free" &&
  isCurrentPlanSelection(plan, interval, currentCloudPlan, currentBillingInterval);

const isSwitchAtPeriodEndCta = (
  plan: TStandardPlan,
  interval: TCloudBillingInterval,
  currentCloudPlan: TDisplayPlan,
  currentBillingInterval: TCloudBillingInterval | null,
  currentPlanLevel: number | null,
  isTrialingWithoutPayment: boolean,
  hasPaymentMethod: boolean,
  pendingChange: TOrganizationStripePendingChange | null
) => {
  if (currentPlanLevel === null) {
    return false;
  }

  if (isCurrentPlanSelection(plan, interval, currentCloudPlan, currentBillingInterval)) {
    return false;
  }

  const isPendingSelection =
    pendingChange?.targetPlan === plan && (plan === "free" || pendingChange.targetInterval === interval);
  if (isPendingSelection) {
    return false;
  }

  if (!hasPaymentMethod && plan !== "free") {
    return false;
  }

  if (isTrialingWithoutPayment && plan === "free") {
    return false;
  }

  return STANDARD_PLAN_LEVEL[plan] <= currentPlanLevel;
};

// Renders one plan-card feature row. Metered features (responses, workflow runs) show a tier tooltip
// sourced from the catalog; plain text features just render their label. Extracted from PricingTable
// to keep that component's cognitive complexity within bounds.
const PlanFeatureContent = ({
  feature,
  billingCatalog,
  selectedInterval,
  locale,
  t,
}: Readonly<{
  feature: TPlanFeature;
  billingCatalog: TStripeBillingCatalogDisplay;
  selectedInterval: TCloudBillingInterval;
  locale: string;
  t: TFunction;
}>) => {
  if (feature.type === "text") {
    return <>{feature.label}</>;
  }

  return (
    <PlanResponseFeature
      plan={feature.plan}
      locale={locale}
      overage={billingCatalog[feature.plan][selectedInterval].responseOverage}
      t={t}
    />
  );
};

export const PricingTable = ({
  userId,
  organization,
  responseCount,
  workspaceCount,
  workflowRunCount,
  isPlanComparison,
  usageCycleStart,
  usageCycleEnd,
  canManage,
  view,
  proPlanShortfall,
  planAddOns,
  proTrialDays,
  currentCloudPlan,
  currentLegacyPlan,
  currentBillingInterval,
  currentSubscriptionStatus,
  pendingChange,
  isStripeSetupIncomplete,
  trialDaysRemaining,
  billingCatalog,
  stripePublishableKey,
}: PricingTableProps) => {
  const { t, i18n } = useTranslation();
  const organizationId = organization.id;
  const router = useRouter();
  const searchParams = useSearchParams();
  const upgradeDriveRef = useRef(false);
  const trialCardDriveRef = useRef(false);
  // Monotonic token guarding the lazy upgrade-charge preview: openConfirmation bumps it so a stale
  // preview can never leak into the modal (mislabeling the "Pay $X now" amount);
  // closeUpgradeConfirmation bumps it too, discarding a dismissed modal's in-flight preview.
  const previewRequestRef = useRef(0);
  const [isRetryingStripeSetup, setIsRetryingStripeSetup] = useState(false);
  const [isPlanActionPending, setIsPlanActionPending] = useState<string | null>(null);
  // Set when an immediate upgrade charge needs confirmation. mode "upgrade" = single confirm (tier
  // upgrade / card-backed convert); "trial-continue" = the pay-prorated-now-or-keep-trial choice modal.
  const [upgradeConfirmation, setUpgradeConfirmation] = useState<{
    plan: Exclude<TStandardPlan, "free">;
    interval: TCloudBillingInterval;
    mode: "upgrade" | "trial-continue";
  } | null>(null);
  // Amount Stripe would charge now (full price incl. tax), fetched lazily for the confirm modal.
  const [upgradePreview, setUpgradePreview] = useState<{
    amountDue: number;
    currency: string;
  } | null>(null);
  const [isLoadingUpgradePreview, setIsLoadingUpgradePreview] = useState(false);
  // A Pro trial returning to Hobby switches immediately (server ends the trial now), so it's gated
  // behind a confirmation dialog. Paid plans still schedule the downgrade for period end (no dialog).
  const [isHobbyDowngradeConfirmOpen, setIsHobbyDowngradeConfirmOpen] = useState(false);
  // The switch off a legacy plan waiting on its warning (what Pro lacks, no way back).
  const [legacySwitch, setLegacySwitch] = useState<{
    plan: Exclude<TStandardPlan, "free">;
    interval: TCloudBillingInterval;
  } | null>(null);
  // Set once the server refuses the trial (this email already had one): Pro's button goes back to a purchase.
  const [isTrialUnavailable, setIsTrialUnavailable] = useState(false);
  const [selectedInterval, setSelectedInterval] = useState<TCloudBillingInterval>(
    currentBillingInterval ?? "monthly"
  );

  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en-US";
  const isTrialing = currentSubscriptionStatus === "trialing";
  const hasPaymentMethod = organization.billing.stripe?.hasPaymentMethod === true;
  const existingSubscriptionId = organization.billing.stripe?.subscriptionId ?? null;
  const canShowSubscriptionButton = canManage && !!organization.billing.stripeCustomerId;
  const isTrialingWithoutPayment = isTrialing && !hasPaymentMethod;
  // Trialing with a card on file: selecting a paid plan converts the trial and charges now (so the
  // user unlocks links/follow-ups immediately), behind the confirm modal so they know they're billed.
  const isTrialingWithPayment = isTrialing && hasPaymentMethod;
  // The paid plan being trialed (Pro today) — the trial banner's pay-now CTA targets it.
  const trialedPaidPlan = isTrialing && currentCloudPlan === "pro" ? currentCloudPlan : null;
  const showPlanSelector = view.planPicker && !isStripeSetupIncomplete;
  // Free starts Pro as a 7-day trial from Pro's own button; a card is needed only when it ends.
  const isProTrialCta = (plan: TStandardPlan) => plan === "pro" && view.proTrial && !isTrialUnavailable;
  const usageCycleLabel = `${formatDateForDisplay(usageCycleStart, locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  })} - ${formatDateForDisplay(usageCycleEnd, locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  })}`;
  const responsesUnlimitedCheck = organization.billing.limits.monthly.responses === null;
  const workspacesUnlimitedCheck = organization.billing.limits.workspaces === null;
  // The workflow-runs card's included volume comes from the billing catalog (derived from the price's
  // own free tier), NOT the entitlement limit, so the number shown is exactly what Stripe leaves
  // uncharged — the two can't drift and reassure a customer they're inside an allowance while being
  // billed (ENG-2193/2194). Null when the current plan has no workflow price, so the card hides.
  const currentPlanCatalogItem = getCurrentPlanCatalogItem(
    billingCatalog,
    currentCloudPlan,
    currentBillingInterval ?? "monthly"
  );
  const workflowRunsLimit = currentPlanCatalogItem?.workflowRunsIncluded ?? null;
  const responsesLimit = organization.billing.limits.monthly.responses;
  const responseOverage = currentPlanCatalogItem?.responseOverage ?? null;
  const trialEndDate = organization.billing.stripe?.trialEnd
    ? new Date(organization.billing.stripe.trialEnd)
    : null;
  const trialEndLabel =
    trialEndDate && Number.isFinite(trialEndDate.getTime())
      ? formatDateForDisplay(trialEndDate, locale, {
          year: "numeric",
          month: "short",
          day: "numeric",
          timeZone: "UTC",
        })
      : null;
  const currentPlanLevel = getCurrentPlanLevel(currentCloudPlan, currentLegacyPlan);
  const currentPlanLabel = getCurrentCloudPlanLabel(currentCloudPlan, t, currentLegacyPlan);

  const clearUpgradeIntent = () => {
    if (globalThis.window === undefined) {
      return;
    }

    globalThis.window.sessionStorage.removeItem(BILLING_PENDING_UPGRADE_PLAN_KEY);
    globalThis.window.sessionStorage.removeItem(BILLING_PENDING_UPGRADE_INTERVAL_KEY);
  };

  const persistUpgradeIntent = (plan: Exclude<TStandardPlan, "free">, interval: TCloudBillingInterval) => {
    if (globalThis.window === undefined) {
      return;
    }

    globalThis.window.sessionStorage.setItem(BILLING_PENDING_UPGRADE_PLAN_KEY, plan);
    globalThis.window.sessionStorage.setItem(BILLING_PENDING_UPGRADE_INTERVAL_KEY, interval);
  };

  // On-session 3D Secure for the upgrade invoice PaymentIntent (uses the saved default card).
  const confirmUpgradeSca = async (
    clientSecret: string
  ): Promise<{
    status: "succeeded" | "processing" | "failed";
    paymentIntentId: string | null;
    stripeError?: StripeError | PaymentIntent.LastPaymentError | null;
  }> => {
    if (!stripePublishableKey) {
      return { status: "failed", paymentIntentId: null };
    }
    const stripe = await getStripeJs(stripePublishableKey);
    if (!stripe) {
      return { status: "failed", paymentIntentId: null };
    }
    const { paymentIntent, error } = await stripe.confirmCardPayment(clientSecret);
    if (error) {
      return { status: "failed", paymentIntentId: error.payment_intent?.id ?? null, stripeError: error };
    }
    if (paymentIntent?.status === "succeeded") {
      return { status: "succeeded", paymentIntentId: paymentIntent.id };
    }
    if (paymentIntent?.status === "processing") {
      return { status: "processing", paymentIntentId: paymentIntent.id };
    }
    // Not confirmed and no error: a decline is recorded on the PaymentIntent.
    return {
      status: "failed",
      paymentIntentId: paymentIntent?.id ?? null,
      stripeError: paymentIntent?.last_payment_error,
    };
  };

  // Completes any required SCA; returns whether the upgrade is applied (succeeded/processing).
  const settleUpgradeConfirmation = async (data: {
    requiresAction?: boolean;
    clientSecret?: string | null;
  }): Promise<{ applied: boolean; message: string | null }> => {
    if (!data.requiresAction || !data.clientSecret) {
      return { applied: true, message: null };
    }

    const outcome = await confirmUpgradeSca(data.clientSecret);
    if (outcome.status === "succeeded" || outcome.status === "processing") {
      return { applied: true, message: null };
    }

    // Abandoned/declined: persist the banner directly (webhook cancel fires late).
    if (outcome.paymentIntentId) {
      // Best-effort, as before: a refusal leaves the banner to the webhook; only a lost request throws.
      await reportUpgradePaymentIssue({
        organizationId,
        paymentIntentId: outcome.paymentIntentId,
      }).catch((error: unknown) => {
        if (isBillingTransportFailure(error)) throw error;
      });
    }
    return {
      applied: false,
      message: getUpgradeConfirmationErrorMessage(outcome.stripeError, t),
    };
  };

  // A plan wait whose refusal reads as "not applied yet", as the server action's did; only a request that
  // got no answer throws.
  const waitForBillingPlanSettled = (targetPlan: TStandardPlan) =>
    waitForBillingPlan({ organizationId, targetPlan }).catch((error: unknown) => {
      if (isBillingTransportFailure(error)) throw error;
      return null;
    });

  // A plan change, or null once a refusal has been shown; only a request that got no answer throws.
  const requestPlanChange = async (
    plan: TStandardPlan,
    interval: TCloudBillingInterval,
    intentKey: string
  ) => {
    try {
      return await changeBillingPlan({ ...getPlanChangePayload(plan, interval), organizationId, intentKey });
    } catch (error) {
      if (isBillingTransportFailure(error)) throw error;
      toast.error(getActionErrorMessage(getBillingErrorReason(error), t));
      return null;
    }
  };

  // Show the success toast that the finalize path stashed before its full reload (see finish()).
  useEffect(() => {
    if (globalThis.window === undefined) {
      return;
    }
    const raw = globalThis.window.sessionStorage.getItem(BILLING_UPGRADE_RESULT_KEY);
    if (!raw) {
      return;
    }
    globalThis.window.sessionStorage.removeItem(BILLING_UPGRADE_RESULT_KEY);
    try {
      const { plan } = JSON.parse(raw) as { plan: TStandardPlan };
      toast.success(
        t("workspace.settings.billing.upgrade_checkout_success", {
          plan: getCurrentCloudPlanLabel(plan ?? "pro", t),
        })
      );
    } catch {
      // Malformed handoff payload — nothing to show.
    }
  }, [t]);

  useEffect(() => {
    if (searchParams.get("checkout_success") !== "1") {
      return;
    }

    if (searchParams.get("upgrade_pending") !== "1") {
      // Card-only setup checkout (e.g. "Continue with Pro after trial"): the webhook attaches the
      // card asynchronously, so a single router.refresh() can race it and leave the stale "add a
      // payment method" CTA showing. Force a bounded resync until the card reflects, then hard-reload
      // (router.refresh() doesn't reliably refetch the billing snapshot) to deterministically drop the CTA.
      if (globalThis.window === undefined || trialCardDriveRef.current) {
        return;
      }
      trialCardDriveRef.current = true;
      const billingUrl = `/organizations/${organizationId}/settings/billing`;
      // Resync can take a few seconds; show a loading state so it doesn't read as a broken save.
      // Generic "Saving" (not the plan-change toast): only the card changes here, not the plan/trial.
      const cardSyncToastId = toast.loading(t("common.saving"));
      void (async () => {
        try {
          await waitForBillingPaymentMethod(organizationId);
        } catch (error) {
          // Best-effort: the reload below renders whatever has synced. Reported rather than left to
          // raise the global "check that it was saved and try again" notice right after checkout.
          Sentry.captureException(error);
        } finally {
          toast.dismiss(cardSyncToastId);
          // Full reload strips checkout_success (blocks re-run on back-nav/refresh) and
          // deterministically re-renders against the now-synced snapshot.
          globalThis.window.location.replace(billingUrl);
        }
      })();
      return;
    }

    // Setup checkout saved the card; finalize the (SCA-capable, on-session) upgrade here.
    if (globalThis.window === undefined || upgradeDriveRef.current) {
      return;
    }

    const checkoutSessionId = searchParams.get("session_id");
    if (!checkoutSessionId) {
      return;
    }

    // Read only for the success-toast label; the finalize action is the source of truth.
    const pendingPlan = globalThis.window.sessionStorage.getItem(BILLING_PENDING_UPGRADE_PLAN_KEY) as Exclude<
      TStandardPlan,
      "free"
    > | null;

    // upgradeDriveRef guarantees a single run; deliberately no `cancelled` cleanup flag — StrictMode's
    // dev mount→unmount→mount would otherwise cancel the real run before the reload, leaving it stale.
    upgradeDriveRef.current = true;
    // Loading toast at the top of this first post-checkout page, shown while we poll for the plan.
    const toastId = toast.loading(t("workspace.settings.billing.upgrade_checkout_pending"));
    const billingUrl = `/organizations/${organizationId}/settings/billing`;

    // A full reload is the only reliable way to render the confirmed plan (router.refresh() doesn't
    // consistently refetch the billing snapshot); hand the toast across it.
    const reloadWithToast = (plan: Exclude<TStandardPlan, "free"> | null) => {
      if (globalThis.window === undefined) return;
      globalThis.window.sessionStorage.setItem(
        BILLING_UPGRADE_RESULT_KEY,
        JSON.stringify({ plan: plan ?? "pro" })
      );
      globalThis.window.location.replace(billingUrl);
    };

    // Terminal state without a reload (error, or the poll timed out): clean the URL, dismiss the
    // loading toast, surface a message. A confirmed upgrade can still synchronize after a timeout.
    const settleWithoutReload = (message: string) => {
      clearUpgradeIntent();
      toast.dismiss(toastId);
      toast.error(message);
      if (globalThis.window !== undefined) {
        globalThis.window.history.replaceState(null, "", billingUrl);
      }
      router.refresh();
    };

    // Poll a Stripe force-sync until the plan reflects in our DB (plan-waits syncs + invalidates the
    // cache each call). Doesn't depend on the async webhook.
    const pollUntilPlanApplied = async (targetPlan: Exclude<TStandardPlan, "free">): Promise<boolean> => {
      const deadline = Date.now() + UPGRADE_SYNC_POLL_TIMEOUT_MS;
      for (;;) {
        const waitResult = await waitForBillingPlanSettled(targetPlan);
        if (waitResult?.plan === targetPlan) return true;
        if (Date.now() >= deadline) return false;
        await sleep(UPGRADE_SYNC_POLL_INTERVAL_MS);
      }
    };

    void runSetupCheckoutUpgrade({
      pendingPlan,
      finalize: async () => {
        try {
          return { data: await finalizeSetupCheckoutUpgrade({ organizationId, checkoutSessionId }) };
        } catch (error) {
          // Only a request that got no answer is "unknown"; a refusal is a failed finalize, as before.
          if (isBillingTransportFailure(error)) throw error;
          return { serverError: getActionErrorMessage(getBillingErrorReason(error), t) };
        }
      },
      confirm: settleUpgradeConfirmation,
      waitForPlan: pollUntilPlanApplied,
    }).then((outcome) => {
      if (outcome.status === "unknown") {
        Sentry.captureException(outcome.error);
        toast.dismiss(toastId);
        // Preserve the URL's session_id and the upgrade intent: this completed setup checkout may
        // still need finalization. Its webhook only saves the card. Reload explicitly resumes the
        // same checkout, whose finalization already handles an applied upgrade without charging twice.
        toast.error(
          <div className="flex flex-col gap-2">
            <span>{t("common.something_went_wrong")}</span>
            <Button variant="secondary" size="sm" onClick={() => globalThis.window.location.reload()}>
              {t("common.reload_page")}
            </Button>
          </div>,
          { duration: Infinity }
        );
      } else if (outcome.status === "failed") {
        settleWithoutReload(outcome.message ?? t("common.something_went_wrong_please_try_again"));
      } else if (outcome.status === "pending") {
        settleWithoutReload(t("workspace.settings.billing.upgrade_checkout_pending"));
      } else {
        reloadWithToast(outcome.plan);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, router, t, organizationId]);

  const paymentError = organization.billing.stripe?.paymentAttemptError;

  useEffect(() => {
    if (!paymentError) {
      return;
    }

    const paymentErrorMessage =
      paymentError.type === "requires_action"
        ? t("workspace.settings.billing.payment_error_requires_action")
        : t("workspace.settings.billing.payment_error_failed_invoice");

    const toastId = toast.error(
      <div>
        <div className="font-medium">{paymentErrorMessage}</div>
        <div className="mt-2 text-sm">
          <Trans
            i18nKey="workspace.settings.billing.payment_error_contact_support"
            components={{
              // eslint-disable-next-line jsx-a11y/anchor-has-content -- Trans injects the link text
              supportLink: <a href="mailto:hola@formbricks.com" className="font-medium underline" />,
            }}
          />
        </div>
      </div>,
      {
        duration: 10000,
        icon: "⚠️",
      }
    );

    return () => {
      toast.dismiss(toastId);
    };
    // Keyed on scalar fields: the billing snapshot object gets a new reference on every
    // server render (router.refresh), which would re-fire the toast for the same error.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paymentError?.type, paymentError?.paymentIntentId, paymentError?.createdAt, t]);

  const planCards = useMemo<TPlanCardData[]>(() => {
    return [
      {
        plan: "free",
        interval: "monthly",
        amount: formatMoney(
          billingCatalog.free.monthly.currency,
          billingCatalog.free.monthly.unitAmount,
          locale
        ),
        description: t("workspace.settings.billing.plan_free_description"),
        features: [
          { type: "text", label: t("workspace.settings.billing.plan_free_feature_responses") },
          { type: "text", label: t("workspace.settings.billing.plan_free_feature_workspaces") },
          { type: "text", label: t("workspace.settings.billing.plan_free_feature_surveys") },
          { type: "text", label: t("workspace.settings.billing.plan_free_feature_question_types") },
          { type: "text", label: t("workspace.settings.billing.plan_free_feature_logic") },
          { type: "text", label: t("workspace.settings.billing.plan_free_feature_partial") },
          { type: "text", label: t("workspace.settings.billing.plan_free_feature_file_uploads") },
          { type: "text", label: t("workspace.settings.billing.plan_free_feature_api") },
        ],
      },
      {
        plan: "pro",
        interval: selectedInterval,
        amount: formatMoney(
          billingCatalog.pro[selectedInterval].currency,
          billingCatalog.pro[selectedInterval].unitAmount,
          locale
        ),
        description: t("workspace.settings.billing.plan_pro_description"),
        features: [
          { type: "text", label: t("workspace.settings.billing.plan_feature_everything_in_free") },
          { type: "text", label: t("workspace.settings.billing.plan_pro_feature_smart_tools") },
          { type: "responses", plan: "pro" },
          { type: "text", label: t("workspace.settings.billing.plan_pro_feature_workspaces") },
          { type: "text", label: t("workspace.settings.billing.plan_pro_feature_unlimited_seats") },
          { type: "text", label: t("workspace.settings.billing.plan_pro_feature_hide_branding") },
          { type: "text", label: t("workspace.settings.billing.plan_pro_feature_contacts") },
          { type: "text", label: t("workspace.settings.billing.plan_pro_feature_integrations") },
          { type: "text", label: t("workspace.settings.billing.plan_pro_feature_sdks") },
          { type: "text", label: t("workspace.settings.billing.plan_pro_feature_ai_translations") },
        ],
      },
    ];
  }, [billingCatalog, locale, selectedInterval, t]);

  const persistOrganizationId = () => {
    if (globalThis.window !== undefined) {
      globalThis.window.sessionStorage.setItem(BILLING_CONFIRMATION_ORGANIZATION_ID_KEY, organizationId);
    }
  };

  const navigateToExternalUrl = (url: string) => {
    if (globalThis.window !== undefined) {
      globalThis.window.location.href = url;
    }
  };

  const openBillingPortal = async () => {
    try {
      const { url } = await createBillingPortalSession(organizationId);
      router.push(url);
    } catch (error) {
      toast.error(getActionErrorMessage(getBillingErrorReason(error), t));
    }
  };

  const openUpgradeCheckout = async (
    plan: Exclude<TStandardPlan, "free">,
    interval: TCloudBillingInterval,
    intentKey: string
  ) => {
    try {
      persistOrganizationId();
      persistUpgradeIntent(plan, interval);
      const { url } = await createSetupCheckoutSession({
        organizationId,
        targetPlan: plan,
        targetInterval: interval,
        intentKey,
      });
      navigateToExternalUrl(url);
    } catch (error) {
      clearUpgradeIntent();
      if (isBillingTransportFailure(error)) {
        console.error("Failed to create upgrade checkout session:", error);
      }
      toast.error(getActionErrorMessage(getBillingErrorReason(error), t));
    }
  };

  const retryStripeSetup = async () => {
    setIsRetryingStripeSetup(true);
    try {
      await requestStripeSetupRetry(organization.id);
      router.refresh();
    } catch (error) {
      toast.error(getActionErrorMessage(getBillingErrorReason(error), t));
    } finally {
      setIsRetryingStripeSetup(false);
    }
  };

  const redirectToPlanCheckout = async (
    plan: Exclude<TStandardPlan, "free">,
    interval: TCloudBillingInterval
  ): Promise<void> => {
    // One click, one intent: a retry of this request reuses its key, so Stripe hands back the same session.
    const intentKey = newBillingIntentKey();
    if (existingSubscriptionId) {
      await openUpgradeCheckout(plan, interval, intentKey);
      return;
    }

    if (interval === "yearly") {
      toast.error(t("workspace.settings.billing.yearly_checkout_unavailable"));
      return;
    }

    persistOrganizationId();
    try {
      const { url } = await createPlanCheckoutSession({
        organizationId,
        targetPlan: plan,
        targetInterval: interval,
        intentKey,
      });
      navigateToExternalUrl(url);
    } catch (error) {
      toast.error(getActionErrorMessage(getBillingErrorReason(error), t));
    }
  };

  // Force-sync until the converted plan lands, then hand the success toast across a full reload —
  // router.refresh() alone doesn't reliably refetch the billing snapshot, so "current plan" would keep
  // showing the trial until a manual refresh. False when there is no window to reload.
  const reloadOnceApplied = async (
    plan: TStandardPlan,
    churnSignal: ReturnType<typeof getFreeDowngradeChurnSignal>
  ): Promise<boolean> => {
    await waitForBillingPlanSettled(plan);
    if (globalThis.window === undefined) return false;
    globalThis.window.sessionStorage.setItem(BILLING_UPGRADE_RESULT_KEY, JSON.stringify({ plan }));
    if (churnSignal === "defer-until-reload") {
      // formbricks.track() only queues the action; a call here would be lost or interrupted
      // by the reload below. Persist a one-shot marker instead and let FormbricksProvider
      // fire the code action once the SDK is set up again after reload. Scoped to the
      // originating user so a logout/login in the same tab before it's consumed can't
      // attribute the cancellation to whoever is signed in when it fires.
      markChurnSurveyPending(globalThis.window.sessionStorage, userId);
    }
    globalThis.window.location.reload();
    return true;
  };

  const handlePlanAction = async (plan: TStandardPlan, interval: TCloudBillingInterval) => {
    posthog.capture("billing_pricing_cta_clicked", {
      plan,
      interval,
      cta: getCtaKey(plan, interval),
    });

    const actionKey = `${plan}-${interval}`;
    setIsPlanActionPending(actionKey);
    // One click, one intent: every Stripe write this change makes carries it.
    const intentKey = newBillingIntentKey();

    try {
      if (!hasPaymentMethod && plan !== "free") {
        await redirectToPlanCheckout(plan, interval);
        return;
      }

      if (
        canCancelCurrentPaidPlanAtPeriodEnd(
          plan,
          interval,
          currentCloudPlan,
          currentBillingInterval,
          isTrialing,
          pendingChange
        )
      ) {
        const result = await requestPlanChange("free", "monthly", intentKey);
        if (!result) return;
        void trackSubscriptionCancelled((event) => formbricks.track(event));
        toast.success(getPlanChangeSuccessMessage(result.mode, t));
        router.refresh();
        return;
      }

      const result = await requestPlanChange(plan, interval, intentKey);
      if (!result) return;

      const settled = await settleUpgradeConfirmation(result);
      if (!settled.applied) {
        if (settled.message) {
          toast.error(settled.message);
        }
        router.refresh();
        return;
      }

      const churnSignal = getFreeDowngradeChurnSignal(plan, result.mode);
      if (churnSignal === "track-now") {
        // Fire an in-app code action so a churn survey can be triggered from the dashboard
        // right after the org drops to the free plan. No reload follows this path, so the SDK
        // has time to deliver it.
        void trackSubscriptionCancelled((event) => formbricks.track(event));
      }

      if (result.mode === "immediate" && (await reloadOnceApplied(plan, churnSignal))) {
        return;
      }

      toast.success(getPlanChangeSuccessMessage(result.mode, t));
      router.refresh();
    } catch (error) {
      console.error("Failed to change billing plan:", error);
      toast.error(t("common.something_went_wrong_please_try_again"));
    } finally {
      setIsPlanActionPending(null);
    }
  };

  // The onboarding trial, started from Billing: Pro for 7 days with no card; it ends on Free unless a plan
  // is bought. A full reload renders the trial, as after any plan change here.
  const startTrial = async (interval: TCloudBillingInterval) => {
    posthog.capture("billing_pricing_cta_clicked", { plan: "pro", interval, cta: "start_pro_trial" });
    setIsPlanActionPending(`pro-${interval}`);
    try {
      await startProTrial(organizationId);
      globalThis.window.location.reload();
    } catch (error) {
      if (getBillingErrorReason(error) === "trial_already_used") {
        setIsTrialUnavailable(true);
        toast.error(t("workspace.settings.billing.trial_already_used"));
      } else {
        toast.error(t("workspace.settings.billing.failed_to_start_trial"));
      }
      setIsPlanActionPending(null);
    }
  };

  // True for any card-on-file path that bills immediately (goes behind the confirm modal): a tier
  // upgrade, or a trial conversion to any paid plan (ends the trial and charges now).
  const willChargeImmediately = (plan: TStandardPlan, interval: TCloudBillingInterval): boolean => {
    if (plan === "free" || !hasPaymentMethod) return false;
    if (isTrialingWithPayment) return true;
    return (
      currentPlanLevel !== null &&
      STANDARD_PLAN_LEVEL[plan] > currentPlanLevel &&
      !isCurrentPlanSelection(plan, interval, currentCloudPlan, currentBillingInterval) &&
      !canCancelCurrentPaidPlanAtPeriodEnd(
        plan,
        interval,
        currentCloudPlan,
        currentBillingInterval,
        isTrialing,
        pendingChange
      )
    );
  };

  // A no-card trial upgrading to a different paid plan adds a card and is charged immediately, so it
  // must go behind the same confirm modal. Continuing the same trial plan only saves a card (billed
  // at trial_end, not now), so it's intentionally excluded.
  const willChargeAfterAddingCard = (plan: TStandardPlan, interval: TCloudBillingInterval): boolean =>
    isTrialingWithoutPayment &&
    plan !== "free" &&
    !isCurrentPlanSelection(plan, interval, currentCloudPlan, currentBillingInterval);

  // The Pro-trial "continue" choice: on the plan currently trialed, pick between paying the full
  // price now (unlock immediately) or keeping the free trial.
  const isProTrialContinue = (plan: TStandardPlan, interval: TCloudBillingInterval): boolean =>
    isTrialing &&
    plan !== "free" &&
    isCurrentPlanSelection(plan, interval, currentCloudPlan, currentBillingInterval);

  const openConfirmation = (
    plan: Exclude<TStandardPlan, "free">,
    interval: TCloudBillingInterval,
    mode: "upgrade" | "trial-continue"
  ) => {
    setUpgradeConfirmation({ plan, interval, mode });
    // Fetch the full charge to show — every conversion and upgrade is billed at full price.
    setUpgradePreview(null);
    setIsLoadingUpgradePreview(true);
    const requestId = ++previewRequestRef.current;
    getUpgradeChargePreview({
      organizationId,
      targetPlan: plan,
      targetInterval: interval,
    })
      .then((preview) => {
        if (previewRequestRef.current !== requestId) return;
        setUpgradePreview(preview);
      })
      .catch(() => {
        if (previewRequestRef.current !== requestId) return;
        setUpgradePreview(null);
      })
      .finally(() => {
        if (previewRequestRef.current !== requestId) return;
        setIsLoadingUpgradePreview(false);
      });
  };

  // A paid plan, past the trial and legacy checks: gate any charge-now action behind a confirmation modal.
  const requestPaidPlanAction = (plan: Exclude<TStandardPlan, "free">, interval: TCloudBillingInterval) => {
    // The two-option "pay now or keep the trial" modal is only for a trial WITHOUT a card yet. Once
    // a card is on file, "Upgrade now" is a normal full-price confirm (below).
    if (isProTrialContinue(plan, interval) && !hasPaymentMethod) {
      openConfirmation(plan, interval, "trial-continue");
      return;
    }
    // Switching off a legacy or custom plan ends it for good; the modal says so before any path —
    // card on file or add-card checkout — replaces it.
    if (
      willChargeImmediately(plan, interval) ||
      willChargeAfterAddingCard(plan, interval) ||
      currentPlanLevel === null
    ) {
      openConfirmation(plan, interval, "upgrade");
      return;
    }
    void handlePlanAction(plan, interval);
  };

  // Gate any charge-now action behind a confirmation modal; everything else runs as before.
  const requestPlanAction = (plan: TStandardPlan, interval: TCloudBillingInterval) => {
    if (plan === "free") {
      // Returning to Free from a Pro trial switches immediately — confirm before ending the trial.
      // Leaving a legacy or custom plan ends it for good, so it is confirmed too. A standard paid plan
      // just schedules the downgrade for period end, so it needs no dialog.
      if (isTrialing || currentPlanLevel === null || currentCloudPlan === "legacy") {
        setIsHobbyDowngradeConfirmOpen(true);
        return;
      }
      void handlePlanAction(plan, interval);
      return;
    }
    if (isProTrialCta(plan)) {
      void startTrial(interval);
      return;
    }
    // A legacy plan cannot be bought again: first the warning with what Pro lacks, then the switch.
    if (view.legacySwitchWarning) {
      setLegacySwitch({ plan, interval });
      return;
    }
    requestPaidPlanAction(plan, interval);
  };

  // Primary action of the trial-continue modal: pay the full price now and convert to paid. Both
  // branches mark the CTA pending before dispatching — the no-card branch skips handlePlanAction
  // (which owns that state) and would otherwise look idle during the Checkout round-trip, inviting a
  // double-click.
  const handleTrialPayNow = (plan: Exclude<TStandardPlan, "free">, interval: TCloudBillingInterval) => {
    if (hasPaymentMethod) {
      void handlePlanAction(plan, interval); // card on file -> convert immediately
      return;
    }
    setIsPlanActionPending(`${plan}-${interval}`);
    // add card -> applySetupCheckoutUpgrade converts. On success the tab is already navigating to
    // Stripe, so what matters is that the error path re-enables the CTA.
    void redirectToPlanCheckout(plan, interval).finally(() => setIsPlanActionPending(null));
  };

  const closeUpgradeConfirmation = () => {
    // Invalidate any in-flight preview so its resolution can't repopulate a just-closed modal.
    previewRequestRef.current += 1;
    setUpgradeConfirmation(null);
    setUpgradePreview(null);
    setIsLoadingUpgradePreview(false);
  };

  const undoPendingChange = async () => {
    setIsPlanActionPending("undo");
    try {
      await undoPendingPlanChange(organizationId);
      toast.success(t("workspace.settings.billing.pending_change_removed"));
      router.refresh();
    } catch (error) {
      if (isBillingTransportFailure(error)) {
        console.error("Failed to undo pending plan change:", error);
      }
      toast.error(getActionErrorMessage(getBillingErrorReason(error), t));
    } finally {
      setIsPlanActionPending(null);
    }
  };

  const getCtaKey = (plan: TStandardPlan, interval: TCloudBillingInterval) => {
    const isCurrentSelection = isCurrentPlanSelection(
      plan,
      interval,
      currentCloudPlan,
      currentBillingInterval
    );

    if (isProTrialCta(plan)) return "start_pro_trial";
    if (isCurrentSelection && isTrialingWithoutPayment) return "unlock_all_plan_features";
    if (isTrialingWithoutPayment && plan === "free") return "downgrade_to_hobby";
    // Trial + card: any paid plan converts the trial and charges now (even the trialed plan itself),
    // so it reads as an upgrade rather than "current plan".
    if (isTrialingWithPayment && plan !== "free") return "upgrade_now";
    if (
      canCancelCurrentPaidPlanAtPeriodEnd(
        plan,
        interval,
        currentCloudPlan,
        currentBillingInterval,
        isTrialing,
        pendingChange
      )
    )
      return "cancel_at_period_end";
    // The current plan stays "Current plan" even while a downgrade is scheduled — only the pending
    // TARGET card (matched by isPendingSelection below) shows "Scheduled". The banner handles undo.
    if (isCurrentSelection) return "current_plan_cta";
    const isPendingSelection =
      pendingChange?.targetPlan === plan && (plan === "free" || pendingChange.targetInterval === interval);
    if (isPendingSelection) return "pending_plan_cta";
    if (!hasPaymentMethod && plan !== "free") return "upgrade_now";
    if (currentPlanLevel === null) return "switch_plan_now";
    return STANDARD_PLAN_LEVEL[plan] > currentPlanLevel ? "upgrade_now" : "switch_at_period_end";
  };

  const getCtaLabel = (plan: TStandardPlan, interval: TCloudBillingInterval) => {
    const isCurrentSelection = isCurrentPlanSelection(
      plan,
      interval,
      currentCloudPlan,
      currentBillingInterval
    );

    if (isProTrialCta(plan)) {
      return t("workspace.settings.billing.start_pro_trial", { count: proTrialDays });
    }

    if (isCurrentSelection && isTrialingWithoutPayment) {
      // Clicking this pays the full plan price now and unlocks the features excluded from the trial
      // (follow-ups, custom links) — so it's "unlock all Pro features", not "continue after trial".
      return t("workspace.settings.billing.unlock_all_plan_features", {
        plan: getCurrentCloudPlanLabel(plan, t),
      });
    }

    if (isTrialingWithoutPayment && plan === "free") {
      return t("workspace.settings.billing.downgrade_to_free");
    }

    if (isTrialingWithPayment && plan !== "free") {
      return t("workspace.settings.billing.upgrade_now");
    }

    if (
      canCancelCurrentPaidPlanAtPeriodEnd(
        plan,
        interval,
        currentCloudPlan,
        currentBillingInterval,
        isTrialing,
        pendingChange
      )
    ) {
      return t("workspace.settings.billing.cancel_at_period_end");
    }

    if (isCurrentSelection) {
      return t("workspace.settings.billing.current_plan_cta");
    }

    const isPendingSelection =
      pendingChange?.targetPlan === plan && (plan === "free" || pendingChange.targetInterval === interval);
    if (isPendingSelection) {
      return t("workspace.settings.billing.pending_plan_cta");
    }

    if (!hasPaymentMethod && plan !== "free") {
      return t("workspace.settings.billing.upgrade_now");
    }

    if (currentPlanLevel === null) {
      return t("workspace.settings.billing.switch_plan_now");
    }

    return STANDARD_PLAN_LEVEL[plan] > currentPlanLevel
      ? t("workspace.settings.billing.upgrade_now")
      : t("workspace.settings.billing.switch_at_period_end");
  };

  // List price for the plan/interval being confirmed, straight from the catalog — NOT from the
  // rendered planCards, which are built from the interval TOGGLE (selectedInterval) and miss
  // (interpolating "") when the modal's interval differs from the toggle.
  const getCatalogPlanAmount = (plan: Exclude<TStandardPlan, "free">, interval: TCloudBillingInterval) =>
    formatMoney(billingCatalog[plan][interval].currency, billingCatalog[plan][interval].unitAmount, locale);

  // Upgrade modal body: calculating placeholder, real prorated charge once previewed, or generic fallback.
  const getUpgradeConfirmationBody = () => {
    if (!upgradeConfirmation) return null;
    const plan = getCurrentCloudPlanLabel(upgradeConfirmation.plan, t);
    const period = getPlanPeriodLabel(upgradeConfirmation.plan, upgradeConfirmation.interval, t);

    if (isLoadingUpgradePreview) {
      return t("workspace.settings.billing.confirm_upgrade_calculating");
    }

    const planCardAmount = getCatalogPlanAmount(upgradeConfirmation.plan, upgradeConfirmation.interval);

    // Deliberately period-neutral ("charged {chargeNow} now"): the same modal covers a mid-cycle
    // proration (ordinary upgrade) and a full fresh period (trial conversion). The old "rest of your
    // billing period" wording was false for trial conversions on a payment-consent screen.
    const body = upgradePreview
      ? t("workspace.settings.billing.confirm_upgrade_body_with_charge", {
          plan,
          period,
          chargeNow: formatMoney(upgradePreview.currency, upgradePreview.amountDue, locale),
        })
      : t("workspace.settings.billing.confirm_upgrade_body", { plan, amount: planCardAmount, period });

    // A legacy or custom plan has no standard tier; switching off it replaces the subscription, so the
    // old plan is gone even if the new one's payment never completes.
    if (currentPlanLevel === null) {
      return `${body}\n\n${t("workspace.settings.billing.confirm_upgrade_ends_current_plan")}`;
    }
    return body;
  };

  // Primary button label for the trial-continue modal ("Pay $X now"); falls back while previewing.
  const getTrialContinuePayNowLabel = () => {
    if (upgradePreview && !isLoadingUpgradePreview) {
      return t("workspace.settings.billing.confirm_trial_continue_pay_now", {
        chargeNow: formatMoney(upgradePreview.currency, upgradePreview.amountDue, locale),
      });
    }
    return t("workspace.settings.billing.confirm_trial_continue_pay_now_generic");
  };

  // Trial-continue modal body, rendered via <Trans> so key words can be bold. Whitespace-pre-line on
  // the modal's <div> turns the \n\n into paragraph breaks between the two bullet options.
  const renderTrialContinueBody = () => {
    if (!upgradeConfirmation) return null;
    if (isLoadingUpgradePreview) return t("workspace.settings.billing.confirm_upgrade_calculating");

    const plan = getCurrentCloudPlanLabel(upgradeConfirmation.plan, t);
    const period = getPlanPeriodLabel(upgradeConfirmation.plan, upgradeConfirmation.interval, t);
    const fullPrice = getCatalogPlanAmount(upgradeConfirmation.plan, upgradeConfirmation.interval);

    if (upgradePreview) {
      return (
        <Trans
          i18nKey="workspace.settings.billing.confirm_trial_continue_body"
          values={{
            plan,
            period,
            fullPrice,
            chargeNow: formatMoney(upgradePreview.currency, upgradePreview.amountDue, locale),
          }}
          components={{ b: <b /> }}
        />
      );
    }
    return (
      <Trans
        i18nKey="workspace.settings.billing.confirm_trial_continue_body_fallback"
        values={{ plan, period, fullPrice }}
        components={{ b: <b /> }}
      />
    );
  };

  // Shared CTA/plan-state derivation, reused by both the comparison table and the card grid.
  const getPlanCtaState = (planCard: TPlanCardData) => {
    const isCurrentSelection = isCurrentPlanSelection(
      planCard.plan,
      planCard.interval,
      currentCloudPlan,
      currentBillingInterval
    );
    const isPendingSelection =
      pendingChange?.targetPlan === planCard.plan &&
      (planCard.plan === "free" || pendingChange.targetInterval === planCard.interval);
    const isCancelAtPeriodEndCta = canCancelCurrentPaidPlanAtPeriodEnd(
      planCard.plan,
      planCard.interval,
      currentCloudPlan,
      currentBillingInterval,
      isTrialing,
      pendingChange
    );
    const isSwitchAtPeriodEndCtaForCard = isSwitchAtPeriodEndCta(
      planCard.plan,
      planCard.interval,
      currentCloudPlan,
      currentBillingInterval,
      currentPlanLevel,
      isTrialingWithoutPayment,
      hasPaymentMethod,
      pendingChange
    );
    const isSecondaryPlanCta = isCancelAtPeriodEndCta || isSwitchAtPeriodEndCtaForCard;
    const isDisabled =
      // A current-selection button is inert only when genuinely the active plan — during a trial
      // (with or without a card) the trialed plan stays actionable, opening the pay-now-or-keep-trial choice.
      (isCurrentSelection && !isTrialing && !isCancelAtPeriodEndCta) ||
      isPendingSelection ||
      isStripeSetupIncomplete;

    return {
      isCurrentSelection,
      isPendingSelection,
      isCancelAtPeriodEndCta,
      isSwitchAtPeriodEndCtaForCard,
      isSecondaryPlanCta,
      isDisabled,
    };
  };

  const planComparisonColumns: TPlanColumn[] = planCards.map((planCard) => {
    const { isCurrentSelection, isPendingSelection, isSecondaryPlanCta, isDisabled } =
      getPlanCtaState(planCard);

    return {
      key: `${planCard.plan}-${planCard.interval}`,
      name: getCurrentCloudPlanLabel(planCard.plan, t),
      description: planCard.description,
      amount: planCard.amount,
      periodLabel: getPlanPeriodLabel(planCard.plan, planCard.interval, t),
      isPopular: planCard.plan === "pro",
      currentBadge: isCurrentSelection,
      pendingBadge: isPendingSelection,
      mostPopularLabel: t("workspace.settings.billing.most_popular"),
      currentBadgeLabel: t("workspace.settings.billing.current_plan_badge"),
      pendingBadgeLabel: t("workspace.settings.billing.pending_plan_badge"),
      showCta: canManage,
      ctaLabel: getCtaLabel(planCard.plan, planCard.interval),
      ctaVariant: isSecondaryPlanCta || planCard.plan !== "pro" ? "secondary" : "default",
      ctaDisabled: isDisabled,
      ctaLoading: isPlanActionPending === `${planCard.plan}-${planCard.interval}`,
      onCtaClick: () => requestPlanAction(planCard.plan, planCard.interval),
    };
  });

  // Plan cards grid (control everywhere; mobile fallback for the comparison test variant).
  const planCardGrid = (
    <div className="grid gap-4 lg:grid-cols-2">
      {planCards.map((planCard) => {
        const { isCurrentSelection, isPendingSelection, isSecondaryPlanCta, isDisabled } =
          getPlanCtaState(planCard);

        return (
          <div
            key={`${planCard.plan}-${planCard.interval}`}
            className={cn(
              "grid h-full grid-rows-[minmax(1.75rem,auto)_minmax(8rem,auto)_minmax(4.5rem,auto)_auto_1fr] rounded-2xl border bg-white p-6 shadow-xs",
              planCard.plan === "pro" ? "border-slate-900/20" : "border-slate-200"
            )}>
            <div className="mb-4 flex min-h-7 items-start gap-2">
              {planCard.plan === "pro" && (
                <span className="rounded-md bg-slate-100 px-2 py-1 text-xs font-medium text-slate-600">
                  {t("workspace.settings.billing.most_popular")}
                </span>
              )}
              {isCurrentSelection && (
                <span className="rounded-md bg-emerald-100 px-2 py-1 text-xs font-medium text-emerald-700">
                  {t("workspace.settings.billing.current_plan_badge")}
                </span>
              )}
              {isPendingSelection && (
                <span className="rounded-md bg-amber-100 px-2 py-1 text-xs font-medium text-amber-700">
                  {t("workspace.settings.billing.pending_plan_badge")}
                </span>
              )}
            </div>

            <div className="min-h-32">
              <h3 className="text-3xl font-semibold text-slate-900">
                {getCurrentCloudPlanLabel(planCard.plan, t)}
              </h3>
              <p className="mt-3 text-sm leading-6 text-slate-500">{planCard.description}</p>
            </div>

            <div className="mt-4 flex min-h-12 items-end gap-2">
              <span className="text-3xl font-normal tracking-tight text-slate-900">{planCard.amount}</span>
              <span className="pb-1 text-sm text-slate-500">
                {getPlanPeriodLabel(planCard.plan, planCard.interval, t)}
              </span>
            </div>

            {canManage && (
              <Button
                variant={isSecondaryPlanCta || planCard.plan !== "pro" ? "secondary" : "default"}
                className="mt-4 w-full"
                disabled={isDisabled}
                loading={isPlanActionPending === `${planCard.plan}-${planCard.interval}`}
                onClick={() => requestPlanAction(planCard.plan, planCard.interval)}>
                {getCtaLabel(planCard.plan, planCard.interval)}
              </Button>
            )}

            <div className="mt-8 border-t border-slate-100 pt-6">
              <p className="mb-4 text-sm font-semibold text-slate-900">
                {t("workspace.settings.billing.this_includes")}
              </p>
              <ul className="space-y-3">
                {planCard.features.map((feature) => (
                  <li
                    key={feature.type === "text" ? feature.label : `${feature.plan}-${feature.type}`}
                    className="flex items-start gap-3 text-sm text-slate-700">
                    <CheckIcon className="mt-0.5 size-4 shrink-0 text-slate-500" />
                    <span>
                      <PlanFeatureContent
                        feature={feature}
                        billingCatalog={billingCatalog}
                        selectedInterval={selectedInterval}
                        locale={locale}
                        t={t}
                      />
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <main>
      <div className="flex max-w-6xl flex-col gap-4">
        {trialDaysRemaining !== null && (
          // One banner for every trial, card on file or not: features stay locked until paid, so the
          // only action is the pay-now confirm modal. Routed through requestPlanAction so the banner
          // picks the SAME modal mode as the plan card CTA (trial-continue without a card, upgrade
          // confirm with one) — identical payment-consent copy for the same conversion. The old
          // card-backed "You're all set, continues automatically" variant contradicted that model.
          <TrialAlert trialDaysRemaining={trialDaysRemaining} className="max-w-5xl">
            <AlertDescription>{t("workspace.settings.billing.trial_alert_description")}</AlertDescription>
            {canManage && trialedPaidPlan && (
              <AlertButton
                onClick={() => requestPlanAction(trialedPaidPlan, currentBillingInterval ?? "monthly")}>
                {t("workspace.settings.billing.unlock_all_plan_features", {
                  plan: getCurrentCloudPlanLabel(trialedPaidPlan, t),
                })}
              </AlertButton>
            )}
          </TrialAlert>
        )}

        {pendingChange && (
          <Alert variant="info" className="max-w-5xl" alertRole="status">
            <AlertTitle>{t("workspace.settings.billing.pending_plan_change_title")}</AlertTitle>
            <AlertDescription>
              {t("workspace.settings.billing.pending_plan_change_description", {
                plan: getCurrentCloudPlanLabel(pendingChange.targetPlan, t),
                date: formatDateForDisplay(new Date(pendingChange.effectiveAt), locale, {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                  timeZone: "UTC",
                }),
              })}
            </AlertDescription>
            {canManage && (
              <AlertButton onClick={() => void undoPendingChange()} loading={isPlanActionPending === "undo"}>
                {t("workspace.settings.billing.keep_current_plan")}
              </AlertButton>
            )}
          </Alert>
        )}

        {isStripeSetupIncomplete && canManage && (
          <Alert variant="warning" className="max-w-5xl" alertRole="status">
            <AlertTitle>{t("workspace.settings.billing.stripe_setup_incomplete")}</AlertTitle>
            <AlertDescription>
              {t("workspace.settings.billing.stripe_setup_incomplete_description")}
            </AlertDescription>
            <AlertButton onClick={() => void retryStripeSetup()} loading={isRetryingStripeSetup}>
              {t("workspace.settings.billing.retry_setup")}
            </AlertButton>
          </Alert>
        )}

        {currentCloudPlan === "custom" && view.planPicker && (
          <Alert className="max-w-5xl" alertRole="status">
            <AlertTitle>{t("workspace.settings.billing.custom_plan_title")}</AlertTitle>
            <AlertDescription>{t("workspace.settings.billing.custom_plan_description")}</AlertDescription>
          </Alert>
        )}

        <SettingsCard
          className="max-w-5xl"
          title={t("workspace.settings.billing.subscription")}
          description={t("workspace.settings.billing.subscription_description")}
          buttonInfo={
            canShowSubscriptionButton
              ? {
                  text: t("workspace.settings.billing.manage_billing_details"),
                  onClick: () => void openBillingPortal(),
                  variant: "secondary",
                }
              : undefined
          }>
          <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-1">
              <p className="text-sm font-semibold text-slate-700">
                {t("workspace.settings.billing.your_plan")}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Badge type="success" size="normal" text={currentPlanLabel} />
                {currentCloudPlan !== "free" && currentBillingInterval && (
                  <Badge
                    type="gray"
                    size="normal"
                    text={
                      currentBillingInterval === "monthly"
                        ? t("workspace.settings.billing.monthly")
                        : t("workspace.settings.billing.yearly")
                    }
                  />
                )}
                {currentSubscriptionStatus === "trialing" && (
                  <Badge
                    type="warning"
                    size="normal"
                    text={t("workspace.settings.billing.status_trialing")}
                  />
                )}
              </div>
              {isTrialing && trialEndLabel && (
                <p className="mt-1 text-sm text-slate-500">
                  {organization.billing.stripe?.trialEndsOnHobby
                    ? t("workspace.settings.billing.trial_cancels_automatically", { date: trialEndLabel })
                    : t("workspace.settings.billing.trial_ends_on", { date: trialEndLabel })}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <UsageCard
                metric={t("common.responses")}
                currentCount={responseCount}
                limit={responsesLimit}
                isUnlimited={responsesUnlimitedCheck}
                unlimitedLabel={t("workspace.settings.billing.unlimited_responses")}
              />
              {/* Only when Stripe's free tier ends at the plan's limit, so "extra" is what Stripe bills. */}
              {responseOverage &&
                isResponseOverageBilledAboveLimit(responsesLimit, responseOverage.tiers) && (
                  <ResponseUsageDetails
                    responseCount={responseCount}
                    includedResponses={responsesLimit}
                    overage={responseOverage}
                    locale={locale}
                  />
                )}
              <p className="text-sm text-slate-500">
                {t("workspace.settings.billing.usage_cycle")}: {usageCycleLabel}
              </p>
            </div>

            {workflowRunsLimit != null && (
              <UsageCard
                metric={t("common.workflow_runs")}
                currentCount={workflowRunCount}
                limit={workflowRunsLimit}
                isUnlimited={false}
                unlimitedLabel={t("workspace.settings.billing.unlimited_workflow_runs")}
              />
            )}

            <UsageCard
              metric={t("common.workspaces")}
              currentCount={workspaceCount}
              limit={organization.billing.limits.workspaces}
              isUnlimited={workspacesUnlimitedCheck}
              unlimitedLabel={t("workspace.settings.billing.unlimited_workspaces")}
            />
          </div>
        </SettingsCard>

        {planAddOns}

        {showPlanSelector && (
          <SettingsCard
            className="max-w-5xl"
            title={t("workspace.settings.billing.plan_selection_title")}
            description={t("workspace.settings.billing.plan_selection_description")}>
            <div className="flex flex-col gap-6">
              <div
                className={cn(
                  "flex w-fit rounded-xl border border-slate-200 bg-slate-100 p-1",
                  isPlanComparison && "self-end"
                )}
                role="tablist"
                aria-label={t("workspace.settings.billing.billing_interval_toggle")}>
                {(["monthly", "yearly"] as const).map((interval) => (
                  <button
                    key={interval}
                    type="button"
                    role="tab"
                    aria-selected={selectedInterval === interval}
                    tabIndex={selectedInterval === interval ? 0 : -1}
                    onClick={() => setSelectedInterval(interval)}
                    className={cn(
                      "rounded-lg px-5 py-2 text-sm font-medium transition-colors",
                      selectedInterval === interval
                        ? "bg-slate-900 text-white"
                        : "text-slate-600 hover:text-slate-900"
                    )}>
                    {interval === "monthly"
                      ? t("workspace.settings.billing.monthly")
                      : t("workspace.settings.billing.yearly")}
                  </button>
                ))}
              </div>

              {isPlanComparison ? (
                <>
                  <div className="lg:hidden">{planCardGrid}</div>
                  <div className="hidden lg:block">
                    <PlanComparisonTable columns={planComparisonColumns} />
                  </div>
                </>
              ) : (
                planCardGrid
              )}
            </div>
          </SettingsCard>
        )}
      </div>

      {upgradeConfirmation?.mode === "trial-continue" && (
        <ConfirmationModal
          open
          setOpen={(value) => {
            if (!value) closeUpgradeConfirmation();
          }}
          title={t("workspace.settings.billing.confirm_trial_continue_title", {
            plan: getCurrentCloudPlanLabel(upgradeConfirmation.plan, t),
          })}
          description={t("workspace.settings.billing.confirm_trial_continue_description")}
          body={renderTrialContinueBody()}
          buttonText={getTrialContinuePayNowLabel()}
          buttonVariant="default"
          buttonLoading={isLoadingUpgradePreview}
          isButtonDisabled={isLoadingUpgradePreview}
          cancelButtonText={t("common.cancel")}
          onConfirm={() => {
            const { plan, interval } = upgradeConfirmation;
            closeUpgradeConfirmation();
            handleTrialPayNow(plan, interval);
          }}
        />
      )}

      {upgradeConfirmation?.mode === "upgrade" && (
        <ConfirmationModal
          open
          setOpen={(value) => {
            if (!value) closeUpgradeConfirmation();
          }}
          title={t("workspace.settings.billing.confirm_upgrade_title")}
          description={t("workspace.settings.billing.confirm_upgrade_description")}
          body={getUpgradeConfirmationBody()}
          buttonText={t("workspace.settings.billing.confirm_upgrade_button")}
          buttonVariant="default"
          buttonLoading={isLoadingUpgradePreview}
          isButtonDisabled={isLoadingUpgradePreview}
          cancelButtonText={t("common.cancel")}
          onConfirm={() => {
            const { plan, interval } = upgradeConfirmation;
            closeUpgradeConfirmation();
            void handlePlanAction(plan, interval);
          }}
        />
      )}

      {legacySwitch && proPlanShortfall && (
        <LegacySwitchModal
          currentPlanLabel={currentPlanLabel}
          shortfall={proPlanShortfall}
          locale={locale}
          onClose={() => setLegacySwitch(null)}
          onConfirm={() => {
            const { plan, interval } = legacySwitch;
            setLegacySwitch(null);
            requestPaidPlanAction(plan, interval);
          }}
        />
      )}

      {isHobbyDowngradeConfirmOpen && (
        <ConfirmationModal
          open
          setOpen={(value) => {
            if (!value) setIsHobbyDowngradeConfirmOpen(false);
          }}
          title={t("workspace.settings.billing.confirm_free_downgrade_title")}
          description={t("workspace.settings.billing.confirm_free_downgrade_description")}
          body={
            isTrialing
              ? t("workspace.settings.billing.confirm_free_downgrade_body", {
                  plan: currentPlanLabel,
                })
              : t("workspace.settings.billing.confirm_free_downgrade_ends_current_plan_body")
          }
          buttonText={t("workspace.settings.billing.downgrade_to_free")}
          buttonVariant="destructive"
          cancelButtonText={t("common.cancel")}
          onConfirm={() => {
            setIsHobbyDowngradeConfirmOpen(false);
            void handlePlanAction("free", "monthly");
          }}
        />
      )}
    </main>
  );
};
