"use client";

import { useMutation } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TCloudBillingInterval } from "@formbricks/types/organizations";
import { SettingsCard } from "@/app/(app)/workspaces/[workspaceId]/settings/components/SettingsCard";
import { formatDateForDisplay } from "@/lib/utils/datetime";
import { Button } from "@/modules/ui/components/button";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import { NumberStepper } from "@/modules/ui/components/number-stepper";
import { getActionErrorMessage } from "../lib/action-error-message";
import { changeExtraWorkspaces, getBillingErrorReason, newBillingIntentKey } from "../lib/api-client";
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
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: price.currency.toUpperCase(),
    minimumFractionDigits: price.unitAmount % 100 === 0 ? 0 : 2,
  }).format(price.unitAmount / 100);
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
 * Billing › Workspaces (ENG-7576): the workspaces in use and on the plan, and on Cloud Pro "Add a
 * workspace" with its price from Stripe and the number of extra workspaces. Self-contained: the billing page
 * places it and hands it the model (`getWorkspacesCardModel`).
 */
export const WorkspacesCard = ({ organizationId, model, workspacePrice, interval }: WorkspacesCardProps) => {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en-US";
  const committedQuantity = model.scheduled?.quantity ?? model.extra;
  const [draftQuantity, setDraftQuantity] = useState(committedQuantity);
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
    <section
      id={WORKSPACES_CARD_ANCHOR}
      aria-label={t("workspace.settings.billing.extra_workspaces.title")}
      className="scroll-mt-4">
      <SettingsCard
        className="max-w-5xl"
        title={t("workspace.settings.billing.extra_workspaces.title")}
        description={t("workspace.settings.billing.extra_workspaces.description")}>
        <div className="flex flex-col gap-4 pb-4">
          <dl className="grid grid-cols-2 gap-4 text-sm">
            <div>
              <dt className="text-slate-500">{t("workspace.settings.billing.extra_workspaces.in_use")}</dt>
              <dd className="text-lg font-semibold text-slate-900" data-testid="workspaces-in-use">
                {model.inUse}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">
                {t("workspace.settings.billing.extra_workspaces.on_your_plan")}
              </dt>
              <dd className="text-lg font-semibold text-slate-900" data-testid="workspaces-on-plan">
                {model.onPlan ?? t("workspace.settings.billing.extra_workspaces.unlimited")}
              </dd>
              {model.included !== null && model.extra > 0 && (
                <dd className="text-xs text-slate-500">
                  {t("workspace.settings.billing.extra_workspaces.included_and_extra", {
                    included: model.included,
                    extra: model.extra,
                  })}
                </dd>
              )}
            </div>
          </dl>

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
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-sm">
                  <p className="font-medium text-slate-900">
                    {t("workspace.settings.billing.extra_workspaces.add_a_workspace")}
                  </p>
                  <p className="text-slate-500">{priceLabel}</p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={mutation.isPending || model.extra >= MAX_EXTRA_WORKSPACES}
                  onClick={() => setPendingQuantity(model.extra + 1)}>
                  <PlusIcon className="size-4" />
                  {t("workspace.settings.billing.extra_workspaces.add_a_workspace")}
                </Button>
              </div>

              <div className="flex flex-wrap items-end justify-between gap-3">
                <div className="w-40">
                  <label htmlFor="extra-workspaces" className="mb-1 block text-sm font-medium text-slate-700">
                    {t("workspace.settings.billing.extra_workspaces.extra_workspaces")}
                  </label>
                  <NumberStepper
                    id="extra-workspaces"
                    value={draftQuantity}
                    onChange={setDraftQuantity}
                    min={model.minimumExtra}
                    max={MAX_EXTRA_WORKSPACES}
                    disabled={mutation.isPending}
                  />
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
    </section>
  );
};
