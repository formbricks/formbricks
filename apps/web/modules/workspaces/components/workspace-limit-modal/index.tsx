"use client";

import Link from "next/link";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { capturePostHogClientEvent, capturePostHogClientEventWhenReady } from "@/lib/posthog/client";
import { LiteLicenseTip } from "@/modules/ee/license-check/components/lite-license-tip";
import { Button } from "@/modules/ui/components/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/modules/ui/components/dialog";
import {
  type TWorkspaceLimitAction,
  type TWorkspaceLimitOffer,
  getWorkspaceLimitAction,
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
const WORKSPACE_LIMIT_UPSELL = "workspaces";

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
  const buttonText: Record<
    Exclude<TWorkspaceLimitAction["type"], "ask-owner-or-manager" | "none">,
    string
  > = {
    "add-workspace": t("common.add_a_workspace"),
    "upgrade-to-pro": t("common.upgrade_to_pro"),
    "get-pro-license": t("common.get_a_pro_license"),
  };
  const isOffered = action.type !== "none";

  useEffect(() => {
    // A contract sees no offer, so nothing was offered to track.
    if (isOffered)
      capturePostHogClientEventWhenReady("upgrade_prompt_viewed", { feature: WORKSPACE_LIMIT_UPSELL });
  }, [isOffered]);

  const renderAction = () => {
    if (action.type === "none") return null;
    if (action.type === "ask-owner-or-manager") {
      return <p className="text-sm text-slate-500">{t("common.ask_an_owner_or_manager_to_upgrade")}</p>;
    }
    return (
      <Button asChild className="w-fit">
        <Link
          href={action.href}
          {...(action.type === "add-workspace" && action.isExternal
            ? { target: "_blank", rel: "noopener noreferrer" }
            : {})}
          onClick={() =>
            capturePostHogClientEvent("upgrade_cta_clicked", { feature: WORKSPACE_LIMIT_UPSELL })
          }>
          {buttonText[action.type]}
        </Link>
      </Button>
    );
  };

  // Adding a workspace and a contract both read "all workspaces are in use"; only the upsell sells a plan.
  const isUpsell = workspaceLimitOffer.type === "upsell";
  const getDescription = () => {
    if (workspaceLimitOffer.type === "add-workspace") {
      return workspaceLimitOffer.isExternal
        ? t("workspace.settings.enterprise.add_a_workspace_description")
        : t("common.add_a_workspace_on_billing_description");
    }
    return t("common.you_have_reached_your_limit_of_workspace_limit", { workspaceLimit });
  };

  return (
    <div className="flex flex-col gap-4">
      <DialogTitle>
        {isUpsell
          ? t("common.unlock_more_workspaces_with_a_higher_plan")
          : t("common.all_workspaces_on_your_plan_are_used")}
      </DialogTitle>
      <DialogDescription>{getDescription()}</DialogDescription>
      {renderAction()}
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
      <DialogContent>
        {showLiteLicenseTip ? (
          <>
            <DialogTitle className="sr-only">{liteTitle}</DialogTitle>
            <LiteLicenseTip
              feature="workspaces"
              title={liteTitle}
              description={t("common.add_workspace_lite_license_description")}
            />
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
