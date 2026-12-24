"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  CircleCheckIcon,
  CopyIcon,
  type LucideIcon,
  MoreVertical,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  SquarePenIcon,
  TrashIcon,
  ZapIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { DeleteDialog } from "@/modules/ui/components/delete-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";
import { useCreativeStatusChange } from "../hooks/use-creative-status-change";
import { useCreativeRowActions } from "../hooks/use-creatives-list";
import { getOpenedSurveyName, surveyLeftUnopenedQuery } from "../lib/last-opener-check";
import type { TCreativeListItem } from "../lib/list-api";
import { getCreativeEditPath } from "../lib/paths";
import { type TPopupDeleteBlocker, getPopupDeleteBlockers } from "../lib/popup-delete";
import { popupOpenersQuery } from "../lib/popup-opener-api";
import { type TRowStatusAction, getRowStatusActions } from "../lib/summary";
import { LastOpenerConfirmationModal } from "./last-opener-confirmation-modal";
import { PopupDeleteBlockedDialog } from "./popup-delete-blocked-dialog";
import { PopupTakedownDialog } from "./popup-takedown-dialog";

const STATUS_ACTION_ICONS: Record<TRowStatusAction["action"], LucideIcon> = {
  publish: ZapIcon,
  pause: PauseIcon,
  keepPaused: PauseIcon,
  resume: PlayIcon,
  close: CircleCheckIcon,
  reopen: RotateCcwIcon,
};

interface CreativeListActionsProps {
  workspaceId: string;
  creative: TCreativeListItem;
}

/**
 * The row menu, built like the surveys and workflows lists' options menu. Writers only.
 */
export const CreativeListActions = ({ workspaceId, creative }: Readonly<CreativeListActionsProps>) => {
  const { t } = useTranslation();
  const router = useRouter();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [isArchiveWarningOpen, setIsArchiveWarningOpen] = useState(false);
  const [deleteBlockers, setDeleteBlockers] = useState<readonly TPopupDeleteBlocker[] | null>(null);
  const queryClient = useQueryClient();
  // Deleting the last creative that opens a live app survey says so in the delete dialog.
  const { data: deleteLeavesSurveyUnopened = false } = useQuery({
    ...surveyLeftUnopenedQuery(workspaceId, creative),
    enabled: isDeleteDialogOpen,
  });
  const surveyName = getOpenedSurveyName(creative);
  const { duplicate, archive, restore, remove } = useCreativeRowActions();
  const statusChange = useCreativeStatusChange({ workspaceId, id: creative.id, type: creative.type });
  const isArchived = creative.displayStatus === "archived";
  const statusActions = getRowStatusActions(creative);
  const name = creative.name || t("workspace.creatives.untitled_creative");
  const fallbackError = t("common.something_went_wrong_please_try_again");
  const onError = (error: Error) => toast.error(getV3ApiErrorMessage(error, fallbackError));
  const editPath = getCreativeEditPath(workspaceId, creative.id);
  const statusActionLabels: Record<TRowStatusAction["action"], string> = {
    publish: t("workspace.creatives.editor.publish"),
    pause: t("workspace.creatives.status_action_pause"),
    keepPaused: t("workspace.creatives.status_action_keep_paused"),
    resume: t("workspace.creatives.status_action_resume"),
    close: t("workspace.creatives.status_action_close"),
    reopen: t("workspace.creatives.status_action_reopen"),
  };
  // A draft's Activate opens the editor, which checks it before it goes live.
  const runStatusAction = (item: TRowStatusAction) => {
    if (item.action === "publish") router.push(editPath);
    else statusChange.changeStatus(item.status, creative.status);
  };

  const handleDuplicate = () =>
    duplicate.mutate(creative.id, {
      onSuccess: () => toast.success(t("workspace.creatives.toast_duplicated")),
      onError,
    });

  const archiveNow = () =>
    archive.mutate(creative.id, {
      onSuccess: () => {
        toast.success(t("workspace.creatives.toast_archived", { name }));
        setIsArchiveWarningOpen(false);
      },
      onError,
    });

  // Archiving the last creative that opens a live app survey asks first.
  const archiveUnlessLastOpener = async () => {
    if (await queryClient.fetchQuery(surveyLeftUnopenedQuery(workspaceId, creative))) {
      setIsArchiveWarningOpen(true);
    } else {
      archiveNow();
    }
  };
  // So does archiving a Pop-up that creatives open: it takes them off the site.
  const handleArchive = () => statusChange.confirmArchive(() => void archiveUnlessLastOpener());

  // Restoring always brings a creative back as a Draft; one whose survey was unlinked has nothing to open.
  const handleRestore = () =>
    restore.mutate(creative.id, {
      onSuccess: (restored) =>
        toast.success(
          restored.warnings.some(({ code }) => code === "destinationMissing")
            ? t("workspace.creatives.toast_restored_without_destination", { name })
            : t("workspace.creatives.toast_restored", { name })
        ),
      onError,
    });

  const handleDelete = () =>
    remove.mutate(creative.id, {
      onSuccess: () => {
        toast.success(t("workspace.creatives.toast_deleted"));
        setIsDeleteDialogOpen(false);
      },
      onError: (error) => {
        // One started opening it since the check below: say why instead of a bare error.
        const blockers = getPopupDeleteBlockers(error);
        if (!blockers) {
          onError(error);
          return;
        }
        setIsDeleteDialogOpen(false);
        setDeleteBlockers(blockers);
      },
    });

  // A Pop-up that Feedback buttons or Banners open can't be deleted: say so before asking to confirm.
  const startDelete = async () => {
    if (creative.type === "popup") {
      try {
        const openers = await queryClient.fetchQuery(
          popupOpenersQuery({ workspaceId, popupId: creative.id })
        );
        if (openers.length > 0) {
          setDeleteBlockers(openers.map((opener) => ({ id: opener.id, name: opener.name })));
          return;
        }
      } catch {
        // The delete itself still refuses with the openers named, so a failed read doesn't block asking.
      }
    }
    setIsDeleteDialogOpen(true);
  };

  return (
    <>
      <DropdownMenu open={isMenuOpen} onOpenChange={setIsMenuOpen}>
        <DropdownMenuTrigger className="z-10" asChild>
          <button
            type="button"
            aria-label={t("common.open_options")}
            className="cursor-pointer rounded-lg border bg-white p-2 hover:bg-slate-50">
            <span className="sr-only">{t("common.open_options")}</span>
            <MoreVertical className="size-4" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="inline-block w-auto min-w-max" align="end">
          <DropdownMenuGroup>
            <DropdownMenuItem
              icon={<SquarePenIcon className="size-4" />}
              onSelect={() => router.push(editPath)}>
              {t("common.edit")}
            </DropdownMenuItem>
            <DropdownMenuItem
              icon={<CopyIcon className="size-4" />}
              disabled={duplicate.isPending}
              onSelect={handleDuplicate}>
              {t("common.duplicate")}
            </DropdownMenuItem>
            {statusActions.map((item) => {
              const Icon = STATUS_ACTION_ICONS[item.action];
              return (
                <DropdownMenuItem
                  key={item.action}
                  icon={<Icon className="size-4" />}
                  disabled={statusChange.isPending}
                  onSelect={() => runStatusAction(item)}>
                  {statusActionLabels[item.action]}
                </DropdownMenuItem>
              );
            })}
            {isArchived ? (
              <DropdownMenuItem
                icon={<ArchiveRestoreIcon className="size-4" />}
                disabled={restore.isPending}
                onSelect={handleRestore}>
                {t("workspace.creatives.restore")}
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem
                icon={<ArchiveIcon className="size-4" />}
                disabled={archive.isPending}
                onSelect={handleArchive}>
                {t("common.archive")}
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-red-600 focus:text-red-600"
              icon={<TrashIcon className="size-4" />}
              onSelect={(event) => {
                // Same as the workflows list: close the menu ourselves, then open the dialog, so the
                // menu's focus return doesn't fight the dialog's.
                event.preventDefault();
                setIsMenuOpen(false);
                void startDelete();
              }}>
              {t("common.delete")}
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      <DeleteDialog
        open={isDeleteDialogOpen}
        setOpen={setIsDeleteDialogOpen}
        deleteWhat={t("workspace.creatives.creative")}
        text={t("workspace.creatives.delete_confirmation", { name })}
        onDelete={handleDelete}
        isDeleting={remove.isPending}>
        {deleteLeavesSurveyUnopened && (
          <p className="text-sm text-amber-700">
            {t("workspace.creatives.last_opener_warning", { survey: surveyName })}
          </p>
        )}
      </DeleteDialog>

      <LastOpenerConfirmationModal
        open={isArchiveWarningOpen}
        onClose={() => setIsArchiveWarningOpen(false)}
        surveyName={surveyName}
        description={t("workspace.creatives.archive_restore_note")}
        confirmText={t("workspace.creatives.archive_anyway")}
        isConfirming={archive.isPending}
        onConfirm={archiveNow}
      />

      <PopupTakedownDialog {...statusChange.takedownDialog} />

      <PopupDeleteBlockedDialog
        open={deleteBlockers !== null}
        setOpen={(open) => {
          if (!open) setDeleteBlockers(null);
        }}
        workspaceId={workspaceId}
        blockers={deleteBlockers ?? []}
      />
    </>
  );
};
