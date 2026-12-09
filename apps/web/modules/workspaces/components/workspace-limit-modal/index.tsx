"use client";

import Link from "next/link";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { capturePostHogClientEvent, capturePostHogClientEventWhenReady } from "@/lib/posthog/client";
import { LiteLicenseTip } from "@/modules/ee/license-check/components/lite-license-tip";
import { Button } from "@/modules/ui/components/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/modules/ui/components/dialog";
import { getUpsellAction } from "@/modules/upsell/lib/upsell";

interface WorkspaceLimitModalProps {
  open: boolean;
  setOpen: React.Dispatch<React.SetStateAction<boolean>>;
  workspaceLimit: number;
  organizationId: string;
  isFormbricksCloud: boolean;
  isOwnerOrManager: boolean;
  // Self-hosted without an active license: the extra workspace comes with the free Lite license.
  showLiteLicenseTip: boolean;
}

/** The analytics name of this offer: the workspace limit is a limit, not a feature of the access map. */
const WORKSPACE_LIMIT_UPSELL = "workspaces";

const WorkspaceLimitUpsell = ({
  workspaceLimit,
  organizationId,
  isFormbricksCloud,
  isOwnerOrManager,
}: Readonly<Omit<WorkspaceLimitModalProps, "open" | "setOpen" | "showLiteLicenseTip">>) => {
  const { t } = useTranslation();
  const action = getUpsellAction({ organizationId, isFormbricksCloud, isOwnerOrManager });

  useEffect(
    () => capturePostHogClientEventWhenReady("upgrade_prompt_viewed", { feature: WORKSPACE_LIMIT_UPSELL }),
    []
  );

  return (
    <div className="flex flex-col gap-4">
      <DialogTitle>{t("common.unlock_more_workspaces_with_a_higher_plan")}</DialogTitle>
      <DialogDescription>
        {t("common.you_have_reached_your_limit_of_workspace_limit", { workspaceLimit })}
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
            {action.type === "upgrade-to-pro" ? t("common.upgrade_to_pro") : t("common.get_a_pro_license")}
          </Link>
        </Button>
      )}
    </div>
  );
};

/** Shown when a new workspace would pass the organization's limit: the one way to more is the plan page. */
export const WorkspaceLimitModal = ({
  open,
  setOpen,
  workspaceLimit,
  organizationId,
  isFormbricksCloud,
  isOwnerOrManager,
  showLiteLicenseTip,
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
          />
        )}
      </DialogContent>
    </Dialog>
  );
};
