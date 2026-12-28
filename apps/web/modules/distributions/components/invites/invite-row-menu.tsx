"use client";

import { BanIcon, CalendarClockIcon, CopyIcon, MoreVertical } from "lucide-react";
import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { copyToClipboard } from "@/lib/utils/clipboard";
import { Button } from "@/modules/ui/components/button";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { useLinkInviteActions } from "../../hooks/use-link-invites";
import { getInviteErrorMessage } from "../../lib/invite-error-message";
import { getInviteRowMenu } from "../../lib/invite-row-menu";
import type { TSurveyInvite } from "../../lib/invites-api-client";
import { ChangeInviteExpiryDialog } from "./change-invite-expiry-dialog";

interface InviteRowMenuProps {
  invite: TSurveyInvite;
  canEdit: boolean;
}

export const InviteRowMenu = ({ invite, canEdit }: Readonly<InviteRowMenuProps>) => {
  const { t } = useTranslation();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isExpiryOpen, setIsExpiryOpen] = useState(false);
  const [isRevokeOpen, setIsRevokeOpen] = useState(false);
  const { revoke } = useLinkInviteActions(invite.surveyId);
  const actions = getInviteRowMenu(invite, { canEdit });

  if (actions.length === 0) return null;

  const handleCopyLink = async () => {
    if (invite.link && (await copyToClipboard(invite.link))) toast.success(t("common.copied_to_clipboard"));
    else toast.error(t("common.failed_to_copy_to_clipboard"));
  };

  const handleRevoke = () =>
    revoke.mutate(
      { surveyId: invite.surveyId, inviteId: invite.id },
      {
        onSuccess: () => {
          toast.success(t("workspace.surveys.distributions.invites.toast_revoked"));
          setIsRevokeOpen(false);
        },
        onError: (error) =>
          toast.error(getInviteErrorMessage(error, t("common.something_went_wrong_please_try_again"))),
      }
    );

  // Close the menu before a dialog opens, so the menu's focus return doesn't fight the dialog's.
  const openDialog = (event: Event, open: (value: boolean) => void) => {
    event.preventDefault();
    setIsMenuOpen(false);
    open(true);
  };

  return (
    <>
      <DropdownMenu open={isMenuOpen} onOpenChange={setIsMenuOpen}>
        <TooltipRenderer tooltipContent={t("common.open_options")}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="text-slate-500"
              aria-label={t("common.open_options")}>
              <MoreVertical aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipRenderer>
        <DropdownMenuContent className="inline-block w-auto min-w-max" align="end">
          <DropdownMenuGroup>
            {actions.includes("copyLink") && (
              <DropdownMenuItem icon={<CopyIcon className="size-4" />} onSelect={() => void handleCopyLink()}>
                {t("common.copy_link")}
              </DropdownMenuItem>
            )}
            {actions.includes("changeExpiry") && (
              <DropdownMenuItem
                icon={<CalendarClockIcon className="size-4" />}
                onSelect={(event) => openDialog(event, setIsExpiryOpen)}>
                {t("workspace.surveys.distributions.invites.change_expiry")}
              </DropdownMenuItem>
            )}
            {actions.includes("revoke") && (
              <DropdownMenuItem
                icon={<BanIcon className="size-4" />}
                onSelect={(event) => openDialog(event, setIsRevokeOpen)}>
                {t("workspace.surveys.distributions.invites.revoke")}
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      {isExpiryOpen && <ChangeInviteExpiryDialog invite={invite} onClose={() => setIsExpiryOpen(false)} />}

      <ConfirmationModal
        open={isRevokeOpen}
        setOpen={setIsRevokeOpen}
        title={t("workspace.surveys.distributions.invites.revoke_title")}
        description={t("workspace.surveys.distributions.invites.revoke_description")}
        body={null}
        buttonText={t("workspace.surveys.distributions.invites.revoke")}
        buttonLoading={revoke.isPending}
        onConfirm={handleRevoke}
      />
    </>
  );
};
