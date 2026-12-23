"use client";

import { LinkIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import type { Dispatch, SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import { LinkedItemsAlert } from "@/modules/ui/components/linked-items-alert";
import { getCreativeEditPath } from "../lib/paths";
import type { TPopupDeleteBlocker } from "../lib/popup-delete";

/**
 * Why a Pop-up can't be deleted, shown instead of the delete confirmation: Feedback buttons or Banners
 * still open it (paused ones too, as they keep their link). Names them and opens the first one, where
 * its button can be pointed elsewhere.
 */
export const PopupDeleteBlockedDialog = ({
  open,
  setOpen,
  workspaceId,
  blockers,
}: Readonly<{
  open: boolean;
  setOpen: Dispatch<SetStateAction<boolean>>;
  workspaceId: string;
  blockers: readonly TPopupDeleteBlocker[];
}>) => {
  const { t } = useTranslation();
  const router = useRouter();
  const [first] = blockers;
  return (
    <ConfirmationModal
      open={open}
      setOpen={setOpen}
      Icon={LinkIcon}
      title={t("workspace.creatives.popup.delete_blocked_title")}
      description={t("workspace.creatives.popup.delete_blocked_description")}
      body={
        <LinkedItemsAlert
          title={t("workspace.creatives.popup.delete_blocked_alert_title")}
          description={t("workspace.creatives.popup.delete_blocked_alert_text")}
          names={blockers.map(({ name }) => name || t("workspace.creatives.untitled_creative"))}
        />
      }
      buttonText={
        first
          ? t("workspace.creatives.popup.edit_opener", {
              name: first.name || t("workspace.creatives.untitled_creative"),
            })
          : t("common.close")
      }
      buttonVariant="default"
      cancelButtonText={t("common.close")}
      onConfirm={() => {
        setOpen(false);
        if (first) router.push(getCreativeEditPath(workspaceId, first.id));
      }}
    />
  );
};
