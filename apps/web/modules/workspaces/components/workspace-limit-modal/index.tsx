"use client";

import { useTranslation } from "react-i18next";
import { LiteLicenseTip } from "@/modules/ee/license-check/components/lite-license-tip";
import { getOrganizationBillingPath } from "@/modules/settings/lib/routes";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/modules/ui/components/dialog";
import { ProgressBar } from "@/modules/ui/components/progress-bar";
import { ProBadge, UpsellAction, useUpsellViewed } from "@/modules/upsell/components/upsell-parts";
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

/** How much of the limit is used: at this dialog, all of it. Says the number before the way out. */
const WorkspaceUsageMeter = ({ workspaceLimit }: { readonly workspaceLimit: number }) => {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between text-sm">
        <span className="text-slate-600">{t("common.workspaces")}</span>
        <span className="font-medium text-slate-900">
          {t("common.workspaces_used_of_limit", { used: workspaceLimit, limit: workspaceLimit })}
        </span>
      </div>
      <ProgressBar progress={1} barColor="bg-slate-900" height={2} />
    </div>
  );
};

const WorkspaceLimitUpsell = ({
  workspaceLimit,
  organizationId,
  isFormbricksCloud,
  isOwnerOrManager,
  workspaceLimitOffer,
}: Readonly<Omit<WorkspaceLimitModalProps, "open" | "setOpen" | "showLiteLicenseTip">>) => {
  const { t } = useTranslation();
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

  return (
    <div className="flex flex-col gap-5">
      {isUpsell && <ProBadge />}
      <DialogTitle className="text-xl leading-7 font-semibold text-slate-900">
        {isUpsell
          ? t("common.unlock_more_workspaces_with_a_higher_plan")
          : t("common.all_workspaces_on_your_plan_are_used")}
      </DialogTitle>
      <WorkspaceUsageMeter workspaceLimit={workspaceLimit} />
      <DialogDescription className="text-sm leading-6 text-slate-600">{getDescription()}</DialogDescription>
      {action.type !== "none" && <WorkspaceLimitOfferAction action={action} />}
    </div>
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
  const { t } = useTranslation();
  const liteTitle = t("common.add_workspace_lite_license_title");

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent width="narrow" className="p-8">
        {showLiteLicenseTip ? (
          <>
            <DialogTitle className="sr-only">{liteTitle}</DialogTitle>
            <LiteLicenseTip
              feature="workspaces"
              title={liteTitle}
              description={t("common.add_workspace_lite_license_description")}
              benefits={[
                t("workspace.settings.enterprise.two_factor_authentication"),
                t("workspace.settings.enterprise.spam_protection"),
                t("workspace.settings.enterprise.uploads_1gb"),
              ]}
              secondaryLink={{
                href: getOrganizationBillingPath(organizationId, false),
                label: t("common.compare_licenses"),
              }}>
              <WorkspaceUsageMeter workspaceLimit={workspaceLimit} />
            </LiteLicenseTip>
          </>
        ) : (
          <WorkspaceLimitUpsell
            workspaceLimit={workspaceLimit}
            organizationId={organizationId}
            isFormbricksCloud={isFormbricksCloud}
            isOwnerOrManager={isOwnerOrManager}
            workspaceLimitOffer={workspaceLimitOffer}
          />
        )}
      </DialogContent>
    </Dialog>
  );
};
