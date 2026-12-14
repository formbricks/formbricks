"use client";

import { useMutation } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TCloudBillingInterval } from "@formbricks/types/organizations";
import { SettingsCard } from "@/app/(app)/workspaces/[workspaceId]/settings/components/SettingsCard";
import { formatDateForDisplay } from "@/lib/utils/datetime";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import { NumberStepper } from "@/modules/ui/components/number-stepper";
import { UsageMeter } from "@/modules/upsell/components/upsell-parts";
import { getActionErrorMessage } from "../lib/action-error-message";
import { changeExtraWorkspaces, getBillingErrorReason, newBillingIntentKey } from "../lib/api-client";
import { formatCents } from "../lib/format-money";
import {
  MAX_EXTRA_WORKSPACES,
  type TWorkspacesCardModel,
  WORKSPACES_CARD_ANCHOR,
} from "../lib/workspace-add-on";

interface WorkspacesCardProps {
  readonly organizationId: string;
  readonly model: TWorkspacesCardModel;
  /** Price of one extra workspace per billing interval, from Stripe. */
  readonly workspacePrice: { currency: string; unitAmount: number | null } | null;
  readonly interval: TCloudBillingInterval;
}

const formatPrice = (price: { currency: string; unitAmount: number | null } | null, locale: string) => {
  if (price?.unitAmount == null) return "";
  return formatCents(price.unitAmount, price.currency, locale);
};

const getErrorMessage = (reason: string, t: TFunction) => {
  if (reason === "below_workspaces_in_use") {
    return t("workspace.settings.billing.extra_workspaces.error_below_workspaces_in_use");
  }
  if (reason === "extra_workspaces_not_available") {
    return t("workspace.settings.billing.extra_workspaces.error_not_available");
  }
  if (reason === "plan_change_pending") {
    return t("workspace.settings.billing.extra_workspaces.error_plan_change_pending");
  }
  if (reason === "too_many_extra_workspaces") {
    return t("workspace.settings.billing.extra_workspaces.error_too_many");
  }
  return getActionErrorMessage(reason, t);
};

/**
 * Billing › Workspaces (ENG-7576), the one place the billing page shows workspaces: how many are in use
 * of the plan's, a warning when that is more than the plan has, and on Cloud Pro one control for the
 * number of extra workspaces, priced from Stripe, which adds and removes them. Self-contained: the
 * billing page places it and hands it the model (`getWorkspacesCardModel`).
 */
export const WorkspacesCard = ({ organizationId, model, workspacePrice, interval }: WorkspacesCardProps) => {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en-US";
  const committedQuantity = model.scheduled?.quantity ?? model.extra;
  const missing = model.onPlan === null ? 0 : Math.max(0, model.inUse - model.onPlan);
  // Over the plan, the stepper starts at the number that covers the workspaces in use.
  const [draftQuantity, setDraftQuantity] = useState(Math.max(committedQuantity, model.minimumExtra));
  const [pendingQuantity, setPendingQuantity] = useState<number | null>(null);

  const price = formatPrice(workspacePrice, locale);
  const priceLabel =
    interval === "yearly"
      ? t("workspace.settings.billing.extra_workspaces.price_per_year", { price })
      : t("workspace.settings.billing.extra_workspaces.price_per_month", { price });

  const mutation = useMutation({
    mutationFn: (quantity: number) =>
      changeExtraWorkspaces({ organizationId, quantity, intentKey: newBillingIntentKey() }),
    onSuccess: (result, quantity) => {
      setPendingQuantity(null);
      setDraftQuantity(quantity);
      if (result.mode === "added") toast.success(t("workspace.settings.billing.extra_workspaces.added"));
      else if (result.mode === "scheduled")
        toast.success(t("workspace.settings.billing.extra_workspaces.scheduled_toast"));
      else toast.success(t("workspace.settings.billing.extra_workspaces.saved"));
      // The server renders the plan's numbers: the endpoint has already synced them from Stripe.
      router.refresh();
    },
    onError: (error) => {
      setPendingQuantity(null);
      toast.error(getErrorMessage(getBillingErrorReason(error), t));
    },
  });

  const isAddingOne = (quantity: number) => quantity === model.extra + 1;

  const confirmBody = (quantity: number) => {
    if (isAddingOne(quantity)) {
      return t("workspace.settings.billing.extra_workspaces.confirm_add_body", { price });
    }
    if (quantity > model.extra) {
      return t("workspace.settings.billing.extra_workspaces.confirm_raise_body", { price });
    }
    if (quantity === model.extra) {
      return t("workspace.settings.billing.extra_workspaces.confirm_keep_body", { count: quantity });
    }
    return t("workspace.settings.billing.extra_workspaces.confirm_lower_body", { count: quantity });
  };

  const isAvailable = model.purchase === "available";

  return (
    <>
      <SettingsCard
        id={WORKSPACES_CARD_ANCHOR}
        className="max-w-5xl scroll-mt-4"
        title={t("workspace.settings.billing.extra_workspaces.title")}
        description={t("workspace.settings.billing.extra_workspaces.description")}>
        <div className="flex flex-col gap-4 pb-4">
          <div data-testid="workspaces-usage">
            <UsageMeter
              label={t("common.workspaces")}
              value={
                model.onPlan === null
                  ? t("workspace.settings.billing.extra_workspaces.in_use_unlimited", { count: model.inUse })
                  : t("common.workspaces_used_of_limit", { used: model.inUse, limit: model.onPlan })
              }
              progress={model.onPlan ? Math.min(1, model.inUse / model.onPlan) : 0}
              tone={missing > 0 ? "warning" : "default"}
            />
            {model.included !== null && model.extra > 0 && (
              <p className="mt-1.5 text-xs text-slate-500">
                {t("workspace.settings.billing.extra_workspaces.included_and_extra", {
                  included: model.included,
                  extra: model.extra,
                })}
              </p>
            )}
          </div>

          {missing > 0 && (
            <Alert variant="warning" size="small">
              <AlertDescription>
                {isAvailable
                  ? t("workspace.settings.billing.extra_workspaces.over_limit_add", {
                      inUse: model.inUse,
                      onPlan: model.onPlan,
                      count: missing,
                    })
                  : t("workspace.settings.billing.extra_workspaces.over_limit", {
                      inUse: model.inUse,
                      onPlan: model.onPlan,
                    })}
              </AlertDescription>
            </Alert>
          )}

          {model.scheduled && (
            <p className="text-sm text-slate-600">
              {t("workspace.settings.billing.extra_workspaces.scheduled", {
                date: formatDateForDisplay(new Date(model.scheduled.at), locale, {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                }),
                count: model.scheduled.quantity,
              })}
            </p>
          )}

          {model.purchase === "needs_payment_method" && (
            <p className="text-sm text-slate-600">
              {t("workspace.settings.billing.extra_workspaces.payment_method_needed")}
            </p>
          )}

          {isAvailable && (
            <div className="flex flex-col gap-4 border-t border-slate-200 pt-4">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <label htmlFor="extra-workspaces" className="block text-sm font-medium text-slate-700">
                    {t("workspace.settings.billing.extra_workspaces.extra_workspaces")}
                  </label>
                  <p className="mb-1.5 text-xs text-slate-500">{priceLabel}</p>
                  <div className="w-40">
                    <NumberStepper
                      id="extra-workspaces"
                      value={draftQuantity}
                      onChange={setDraftQuantity}
                      min={model.minimumExtra}
                      max={MAX_EXTRA_WORKSPACES}
                      disabled={mutation.isPending}
                    />
                  </div>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={mutation.isPending || draftQuantity === committedQuantity}
                  onClick={() => setPendingQuantity(draftQuantity)}>
                  {t("workspace.settings.billing.extra_workspaces.save")}
                </Button>
              </div>

              <p className="text-xs text-slate-500">
                {t("workspace.settings.billing.extra_workspaces.charge_note")}
                {model.minimumExtra > 0 &&
                  ` ${t("workspace.settings.billing.extra_workspaces.minimum_note")}`}
              </p>
            </div>
          )}
        </div>
      </SettingsCard>

      {pendingQuantity !== null && (
        <ConfirmationModal
          open
          setOpen={(open) => {
            if (!open) setPendingQuantity(null);
          }}
          title={
            isAddingOne(pendingQuantity)
              ? t("workspace.settings.billing.extra_workspaces.confirm_add_title")
              : t("workspace.settings.billing.extra_workspaces.confirm_change_title")
          }
          body={<p className="text-sm text-slate-700">{confirmBody(pendingQuantity)}</p>}
          buttonText={
            isAddingOne(pendingQuantity)
              ? t("workspace.settings.billing.extra_workspaces.add_a_workspace")
              : t("workspace.settings.billing.extra_workspaces.save")
          }
          buttonVariant="default"
          buttonLoading={mutation.isPending}
          onConfirm={() => mutation.mutate(pendingQuantity)}
        />
      )}
    </>
  );
};
