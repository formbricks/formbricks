"use client";

import { CheckIcon } from "lucide-react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import { LiteLicenseRequestButton } from "@/modules/ee/license-check/components/lite-license-tip";
import { getOrganizationBillingPath } from "@/modules/settings/lib/routes";
import { Button } from "@/modules/ui/components/button";
import { Dialog, DialogContent } from "@/modules/ui/components/dialog";
import { UpsellDialogLayout } from "@/modules/upsell/components/upsell-dialog";
import { LiteBadge, ProBadge, UpsellAction, useUpsellViewed } from "@/modules/upsell/components/upsell-parts";
import type { TUpsellAction, TUpsellFeature } from "@/modules/upsell/lib/upsell";
import {
  type TWorkspaceLimitOffer,
  getWorkspaceLimitAction,
  getWorkspaceLimitDescription,
} from "@/modules/workspaces/lib/workspace-limit-action";

interface WorkspaceLimitModalProps {
  open: boolean;
  setOpen: React.Dispatch<React.SetStateAction<boolean>>;
  workspaceLimit: number;
  organizationId: string;
  isFormbricksCloud: boolean;
  isOwnerOrManager: boolean;
  // Self-hosted without an active license: the extra workspace comes with the free Lite license.
  showLiteLicenseTip: boolean;
  // Worked out on the server (`getWorkspaceLimitOffer`): add a workspace, the upsell, or nothing.
  workspaceLimitOffer: TWorkspaceLimitOffer;
}

/** The analytics name of this offer: the workspace limit is a limit, not a feature of the access map. */
const WORKSPACE_LIMIT_UPSELL = "workspaces" satisfies TUpsellFeature;

/** The offered next step. Mounted only when there is one, so a contract reports no impression. */
const WorkspaceLimitOfferAction = ({ action }: { readonly action: TUpsellAction }) => {
  useUpsellViewed(WORKSPACE_LIMIT_UPSELL);
  return <UpsellAction action={action} feature={WORKSPACE_LIMIT_UPSELL} className="w-fit" />;
};

/** At this dialog the whole limit is used: says the number before the way out. */
const useWorkspaceMeter = (workspaceLimit: number) => {
  const { t } = useTranslation();
  return {
    label: t("common.workspaces"),
    value: t("common.workspaces_used_of_limit", { used: workspaceLimit, limit: workspaceLimit }),
    progress: 1,
  };
};

const WorkspaceLimitUpsell = ({
  workspaceLimit,
  organizationId,
  isFormbricksCloud,
  isOwnerOrManager,
  workspaceLimitOffer,
  onClose,
}: Readonly<
  Omit<WorkspaceLimitModalProps, "open" | "setOpen" | "showLiteLicenseTip"> & { onClose: () => void }
>) => {
  const { t } = useTranslation();
  const meter = useWorkspaceMeter(workspaceLimit);
  const action = getWorkspaceLimitAction({
    organizationId,
    isFormbricksCloud,
    isOwnerOrManager,
    offer: workspaceLimitOffer,
  });
  // Adding a workspace and a contract both read "all workspaces are in use"; only the upsell sells a plan.
  const isUpsell = workspaceLimitOffer.type === "upsell";
  const getDescription = () => {
    const description = getWorkspaceLimitDescription(action);
    if (description === "add-in-license-portal") {
      return t("workspace.settings.enterprise.add_a_workspace_description");
    }
    if (description === "add-on-billing") return t("common.add_a_workspace_on_billing_description");
    return t("common.you_have_reached_your_limit_of_workspace_limit", { workspaceLimit });
  };

  const canAct = action.type !== "none" && action.type !== "ask-owner-or-manager";

  return (
    <UpsellDialogLayout
      badge={isUpsell ? <ProBadge /> : undefined}
      title={
        isUpsell
          ? t("common.unlock_more_workspaces_with_a_higher_plan")
          : t("common.all_workspaces_on_your_plan_are_used")
      }
      description={getDescription()}
      meter={meter}
      secondaryAction={
        <Button type="button" variant="secondary" onClick={onClose}>
          {canAct ? t("common.cancel") : t("common.close")}
        </Button>
      }
      primaryAction={canAct ? <WorkspaceLimitOfferAction action={action} /> : undefined}>
      {action.type === "ask-owner-or-manager" && <WorkspaceLimitOfferAction action={action} />}
    </UpsellDialogLayout>
  );
};

/** Self-hosted without a license: the extra workspace comes free with the Lite license. */
const WorkspaceLimitLiteOffer = ({
  workspaceLimit,
  organizationId,
}: {
  readonly workspaceLimit: number;
  readonly organizationId: string;
}) => {
  const { t } = useTranslation();
  const meter = useWorkspaceMeter(workspaceLimit);
  const benefits = [
    t("workspace.settings.enterprise.two_factor_authentication"),
    t("workspace.settings.enterprise.spam_protection"),
    t("workspace.settings.enterprise.uploads_1gb"),
  ];

  return (
    <UpsellDialogLayout
      badge={<LiteBadge />}
      title={t("common.add_workspace_lite_license_title")}
      description={t("common.add_workspace_lite_license_description")}
      meter={meter}
      secondaryAction={
        <Button asChild variant="secondary">
          <Link href={getOrganizationBillingPath(organizationId, false)}>{t("common.compare_licenses")}</Link>
        </Button>
      }
      primaryAction={<LiteLicenseRequestButton feature="workspaces" />}>
      <ul className="flex flex-col gap-2">
        {benefits.map((benefit) => (
          <li key={benefit} className="flex items-start gap-2 text-sm text-slate-700">
            <CheckIcon className="mt-0.5 size-4 shrink-0 text-teal-700" aria-hidden="true" />
            {benefit}
          </li>
        ))}
      </ul>
      <p className="text-xs text-slate-500">{t("common.lite_license_key_by_email")}</p>
    </UpsellDialogLayout>
  );
};

/** Shown when a new workspace would pass the organization's limit: it adds one, upsells, or (a contract) only says so. */
export const WorkspaceLimitModal = ({
  open,
  setOpen,
  workspaceLimit,
  organizationId,
  isFormbricksCloud,
  isOwnerOrManager,
  showLiteLicenseTip,
  workspaceLimitOffer,
}: Readonly<WorkspaceLimitModalProps>) => {
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent width="narrow">
        {showLiteLicenseTip ? (
          <WorkspaceLimitLiteOffer workspaceLimit={workspaceLimit} organizationId={organizationId} />
        ) : (
          <WorkspaceLimitUpsell
            workspaceLimit={workspaceLimit}
            organizationId={organizationId}
            isFormbricksCloud={isFormbricksCloud}
            isOwnerOrManager={isOwnerOrManager}
            workspaceLimitOffer={workspaceLimitOffer}
            onClose={() => setOpen(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
};
