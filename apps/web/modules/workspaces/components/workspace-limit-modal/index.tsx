"use client";

import { useTranslation } from "react-i18next";
import { LiteLicenseTip } from "@/modules/ee/license-check/components/lite-license-tip";
import { Dialog, DialogContent, DialogTitle } from "@/modules/ui/components/dialog";
import { ModalButton, UpgradePrompt } from "@/modules/ui/components/upgrade-prompt";

interface WorkspaceLimitModalProps {
  open: boolean;
  setOpen: React.Dispatch<React.SetStateAction<boolean>>;
  workspaceLimit: number;
  buttons: [ModalButton, ModalButton];
  // Self-hosted without an active license: the extra workspace comes with the free Lite license.
  showLiteLicenseTip: boolean;
  // Cloud Pro (ENG-7576): one more workspace can be added on Billing, so lead there instead of upselling.
  addWorkspaceHref?: string;
}

export const WorkspaceLimitModal = ({
  open,
  setOpen,
  workspaceLimit,
  buttons,
  showLiteLicenseTip,
  addWorkspaceHref,
}: Readonly<WorkspaceLimitModalProps>) => {
  const { t } = useTranslation();
  const getTitle = () => {
    if (showLiteLicenseTip) return t("common.add_workspace_lite_license_title");
    if (addWorkspaceHref) return t("common.all_workspaces_on_your_plan_are_used");
    return t("common.unlock_more_workspaces_with_a_higher_plan");
  };
  const title = getTitle();
  const [, cancelButton] = buttons;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogTitle className="sr-only">{title}</DialogTitle>
        {showLiteLicenseTip ? (
          <LiteLicenseTip
            feature="workspaces"
            title={title}
            description={t("common.add_workspace_lite_license_description")}
          />
        ) : (
          <UpgradePrompt
            title={title}
            description={
              addWorkspaceHref
                ? t("common.add_a_workspace_on_billing_description")
                : t("common.you_have_reached_your_limit_of_workspace_limit", { workspaceLimit })
            }
            buttons={
              addWorkspaceHref
                ? [{ text: t("common.add_a_workspace"), href: addWorkspaceHref }, cancelButton]
                : buttons
            }
            feature="workspaces"
          />
        )}
      </DialogContent>
    </Dialog>
  );
};
