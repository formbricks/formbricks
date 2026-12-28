"use client";

import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  CopyIcon,
  LockIcon,
  type LucideIcon,
  MoreVertical,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  SquarePenIcon,
  TrashIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { copyToClipboard } from "@/lib/utils/clipboard";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Button } from "@/modules/ui/components/button";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import { DeleteDialog } from "@/modules/ui/components/delete-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { useDistributionRowActions } from "../hooks/use-distributions";
import type { TDistribution, TDistributionStatusMove } from "../lib/api-client";
import { getDistributionEditPath } from "../lib/paths";
import { getDistributionRowMenu } from "../lib/row-menu";
import { RenameDistributionDialog } from "./rename-distribution-dialog";

const MOVE_ICONS: Record<TDistributionStatusMove, LucideIcon> = {
  pause: PauseIcon,
  resume: PlayIcon,
  archive: ArchiveIcon,
  unarchive: ArchiveRestoreIcon,
};

interface DistributionRowMenuProps {
  workspaceId: string;
  distribution: TDistribution;
  canEdit: boolean;
}

export const DistributionRowMenu = ({
  workspaceId,
  distribution,
  canEdit,
}: Readonly<DistributionRowMenuProps>) => {
  const { t } = useTranslation();
  const router = useRouter();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isRenameOpen, setIsRenameOpen] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  // The move outlives its dialog, so the title and button keep their words while the dialog closes.
  const [closingMove, setClosingMove] = useState<"pause" | "archive">("pause");
  const [isClosingOpen, setIsClosingOpen] = useState(false);
  const { move, rename, remove } = useDistributionRowActions(distribution.surveyId);
  const { actions, isDeleteBlocked } = getDistributionRowMenu(distribution, { canEdit });
  const ids = { surveyId: distribution.surveyId, distributionId: distribution.id };
  const fallbackError = t("common.something_went_wrong_please_try_again");
  const onError = (error: unknown) => toast.error(getV3ApiErrorMessage(error, fallbackError));

  if (actions.length === 0) return null;

  const moveLabels: Record<TDistributionStatusMove, string> = {
    pause: t("workspace.surveys.distributions.pause"),
    resume: t("workspace.surveys.distributions.resume"),
    archive: t("common.archive"),
    unarchive: t("common.unarchive"),
  };
  const moveToasts: Record<TDistributionStatusMove, string> = {
    pause: t("workspace.surveys.distributions.toast_paused"),
    resume: t("workspace.surveys.distributions.toast_resumed"),
    archive: t("workspace.surveys.distributions.toast_archived"),
    unarchive: t("workspace.surveys.distributions.toast_unarchived"),
  };

  // Archive and delete take this row out of the list before the write settles, and `mutate` drops its
  // callbacks once the row is gone. Awaiting the write keeps the toast.
  const runMove = async (action: TDistributionStatusMove) => {
    try {
      await move.mutateAsync({ ...ids, move: action });
      toast.success(moveToasts[action]);
    } catch (error) {
      onError(error);
    } finally {
      setIsClosingOpen(false);
    }
  };

  const handleCopyLink = async () => {
    if (await copyToClipboard(distribution.link)) toast.success(t("common.copied_to_clipboard"));
    else toast.error(fallbackError);
  };

  const handleRename = async (name: string) => {
    await rename.mutateAsync(
      { ...ids, name },
      { onSuccess: () => toast.success(t("workspace.surveys.distributions.toast_renamed")), onError }
    );
  };

  const handleDelete = async () => {
    try {
      await remove.mutateAsync(ids);
      toast.success(t("workspace.surveys.distributions.toast_deleted"));
      setIsDeleteOpen(false);
    } catch (error) {
      onError(error);
    }
  };

  // Close the menu before a dialog opens, so the menu's focus return doesn't fight the dialog's.
  const openDialog = (event: Event, open: (value: boolean) => void) => {
    event.preventDefault();
    setIsMenuOpen(false);
    open(true);
  };

  const renderItem = (action: (typeof actions)[number]) => {
    switch (action) {
      case "edit":
        return (
          <DropdownMenuItem
            key={action}
            icon={<SquarePenIcon className="size-4" />}
            onSelect={() =>
              router.push(getDistributionEditPath(workspaceId, ids.surveyId, ids.distributionId))
            }>
            {t("common.edit")}
          </DropdownMenuItem>
        );
      case "copyLink":
        return (
          <DropdownMenuItem
            key={action}
            icon={<CopyIcon className="size-4" />}
            onSelect={() => void handleCopyLink()}>
            {t("common.copy_link")}
          </DropdownMenuItem>
        );
      case "rename":
        return (
          <DropdownMenuItem
            key={action}
            icon={<PencilIcon className="size-4" />}
            onSelect={(event) => openDialog(event, setIsRenameOpen)}>
            {t("common.rename")}
          </DropdownMenuItem>
        );
      case "delete":
        return [
          <DropdownMenuSeparator key="delete-separator" />,
          isDeleteBlocked ? (
            // A disabled item takes no pointer events, so the span around it opens the reason.
            <TooltipRenderer
              key={action}
              tooltipContent={t("workspace.surveys.distributions.delete_blocked_has_responses")}>
              <DropdownMenuItem disabled icon={<TrashIcon className="size-4" />}>
                {t("common.delete")}
                <LockIcon className="ms-auto size-3.5" aria-hidden="true" />
              </DropdownMenuItem>
            </TooltipRenderer>
          ) : (
            <DropdownMenuItem
              key={action}
              icon={<TrashIcon className="size-4" />}
              onSelect={(event) => openDialog(event, setIsDeleteOpen)}>
              {t("common.delete")}
            </DropdownMenuItem>
          ),
        ];
      default: {
        const Icon = MOVE_ICONS[action];
        // Closing a live link stops the people answering through it right now, so it asks first.
        const isClosing = distribution.status === "active" && (action === "pause" || action === "archive");
        return (
          <DropdownMenuItem
            key={action}
            icon={<Icon className="size-4" />}
            disabled={move.isPending}
            onSelect={(event) =>
              isClosing
                ? openDialog(event, () => {
                    setClosingMove(action);
                    setIsClosingOpen(true);
                  })
                : runMove(action)
            }>
            {moveLabels[action]}
          </DropdownMenuItem>
        );
      }
    }
  };

  const invites = distribution.stats.invites;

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
          <DropdownMenuGroup>{actions.map(renderItem)}</DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      {isRenameOpen && (
        <RenameDistributionDialog
          initialName={distribution.name}
          onClose={() => setIsRenameOpen(false)}
          onSubmit={handleRename}
        />
      )}

      <ConfirmationModal
        open={isClosingOpen}
        setOpen={setIsClosingOpen}
        title={
          closingMove === "archive"
            ? t("workspace.surveys.distributions.archive_title")
            : t("workspace.surveys.distributions.pause_title")
        }
        description={t("workspace.surveys.distributions.close_live_description")}
        body={null}
        buttonText={moveLabels[closingMove]}
        buttonLoading={move.isPending}
        onConfirm={() => runMove(closingMove)}
      />

      <DeleteDialog
        open={isDeleteOpen}
        setOpen={setIsDeleteOpen}
        deleteWhat={distribution.name}
        title={t("workspace.surveys.distributions.delete_title", { name: distribution.name })}
        buttonLabel={t("common.delete")}
        text={
          invites > 0
            ? t("workspace.surveys.distributions.delete_with_invites", { count: invites })
            : t("workspace.surveys.distributions.delete_description")
        }
        onDelete={handleDelete}
        isDeleting={remove.isPending}
      />
    </>
  );
};
