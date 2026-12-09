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
  // Cloud Pro (ENG-7576): one more workspace can be added on Billing, so lead there instead of upselling.
  addWorkspaceHref?: string;
}

/** The analytics name of this offer: the workspace limit is a limit, not a feature of the access map. */
const WORKSPACE_LIMIT_UPSELL = "workspaces";

const WorkspaceLimitUpsell = ({
  workspaceLimit,
  organizationId,
  isFormbricksCloud,
  isOwnerOrManager,
  addWorkspaceHref,
}: Readonly<Omit<WorkspaceLimitModalProps, "open" | "setOpen" | "showLiteLicenseTip">>) => {
  const { t } = useTranslation();
  const action = getWorkspaceLimitAction({
    organizationId,
    isFormbricksCloud,
    isOwnerOrManager,
    addWorkspaceHref,
  });
  const buttonText: Record<Exclude<TWorkspaceLimitAction["type"], "ask-owner-or-manager">, string> = {
    "add-workspace": t("common.add_a_workspace"),
    "upgrade-to-pro": t("common.upgrade_to_pro"),
    "get-pro-license": t("common.get_a_pro_license"),
  };

  useEffect(
    () => capturePostHogClientEventWhenReady("upgrade_prompt_viewed", { feature: WORKSPACE_LIMIT_UPSELL }),
    []
  );

  return (
    <div className="flex flex-col gap-4">
      <DialogTitle>
        {addWorkspaceHref
          ? t("common.all_workspaces_on_your_plan_are_used")
          : t("common.unlock_more_workspaces_with_a_higher_plan")}
      </DialogTitle>
      <DialogDescription>
        {addWorkspaceHref
          ? t("common.add_a_workspace_on_billing_description")
          : t("common.you_have_reached_your_limit_of_workspace_limit", { workspaceLimit })}
      </DialogDescription>
      {action.type === "ask-owner-or-manager" ? (
        <p className="text-sm text-slate-500">{t("common.ask_an_owner_or_manager_to_upgrade")}</p>
      ) : (
        <Button asChild className="w-fit">
          <Link
            href={action.href}
            onClick={() =>
              capturePostHogClientEvent("upgrade_cta_clicked", { feature: WORKSPACE_LIMIT_UPSELL })
            }>
            {buttonText[action.type]}
          </Link>
        </Button>
      )}
    </div>
  );
};

/** Shown when a new workspace would pass the organization's limit: it leads to Billing or the plan page. */
export const WorkspaceLimitModal = ({
  open,
  setOpen,
  workspaceLimit,
  organizationId,
  isFormbricksCloud,
  isOwnerOrManager,
  showLiteLicenseTip,
  addWorkspaceHref,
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
            addWorkspaceHref={addWorkspaceHref}
          />
        )}
      </DialogContent>
    </Dialog>
  );
};
