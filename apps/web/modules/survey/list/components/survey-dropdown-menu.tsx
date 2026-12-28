"use client";

import { useQueryClient } from "@tanstack/react-query";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowRightLeftIcon,
  CopyIcon,
  EyeIcon,
  LinkIcon,
  MoreVertical,
  PencilIcon,
  SquarePenIcon,
  TrashIcon,
  UsersIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { logger } from "@formbricks/logger";
import type { TSurveyStatus } from "@formbricks/types/surveys/types";
import { useWorkspace } from "@/app/(app)/workspaces/[workspaceId]/context/workspace-context";
import { cn } from "@/lib/cn";
import { loggableError } from "@/lib/utils/loggable-error";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { useIsSurveyLinkPaused } from "@/modules/distributions/hooks/use-distributions";
import { SurveyStatusChangeDialog } from "@/modules/ee/creatives/components/survey-side/survey-status-change-dialog";
import {
  useSurveyLinkedCreatives,
  useSurveyStatusChangeWithCreatives,
} from "@/modules/ee/creatives/hooks/use-survey-linked-creatives";
import { getLinkedCreativesBlockers } from "@/modules/ee/creatives/lib/survey-side";
import { ArchiveSurveyRetentionWarning } from "@/modules/ee/data-retention/components/survey/archive-survey-retention-warning";
import { EditPublicSurveyAlertDialog } from "@/modules/survey/components/edit-public-survey-alert-dialog";
import { SurveyEditorLink } from "@/modules/survey/components/survey-editor-link";
import { useExportSurvey } from "@/modules/survey/export/hooks/use-export-survey";
import type { TSurveyExportFormat } from "@/modules/survey/export/lib/formats";
import { useOpenSurveyEditor } from "@/modules/survey/lib/open-survey-editor";
import {
  SURVEY_STATUS_ACTION_ICONS,
  getSurveyStatusActionLabel,
  getSurveyStatusActions,
  getSurveyStatusToast,
} from "@/modules/survey/lib/status-change";
import { getSurveyLinkUrl } from "@/modules/survey/lib/survey-link";
import { CopySurveyModal } from "@/modules/survey/list/components/copy-survey-modal";
import { RenameSurveyModal } from "@/modules/survey/list/components/rename-survey-modal";
import { copySurvey } from "@/modules/survey/list/lib/api-client";
import { getBrandKitCopyNotice } from "@/modules/survey/list/lib/brand-kit-notice";
import { getCustomCssCopyNotice } from "@/modules/survey/list/lib/custom-css-notice";
import { getDistributionCopyNotice } from "@/modules/survey/list/lib/distribution-notice";
import { surveyKeys } from "@/modules/survey/list/lib/query";
import { shouldWarnBeforeEditing } from "@/modules/survey/list/lib/utils";
import { TSurveyListItem } from "@/modules/survey/list/types/survey-overview";
import { CollaborateModal } from "@/modules/survey/visibility/components/collaborate-modal";
import { type TSurveyVisibilityUiGate, showVisibilityControls } from "@/modules/survey/visibility/lib/state";
import type { TSurveyVisibilityBlocker } from "@/modules/survey/visibility/types";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import { DeleteDialog } from "@/modules/ui/components/delete-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";
import { LinkedItemsAlert } from "@/modules/ui/components/linked-items-alert";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface SurveyDropDownMenuProps {
  survey: TSurveyListItem;
  publicDomain: string;
  /** The viewer can't add surveys to this workspace, so nothing here copies one. */
  isSurveyCreationDisabled: boolean;
  /** The viewer can't change this survey. */
  isReadOnly: boolean;
  deleteSurvey: (surveyId: string) => Promise<void>;
  updateSurveyStatus: (surveyId: string, status: TSurveyStatus) => Promise<void>;
  archiveSurvey: (surveyId: string) => Promise<void>;
  restoreSurvey: (surveyId: string) => Promise<void>;
  renameSurvey: (surveyId: string, name: string) => Promise<void>;
  /** ENG-3395: the restricted-surveys gate; Collaborate also needs the right to change visibility. */
  surveyVisibilityGate: TSurveyVisibilityUiGate;
  listQueryKey: ReturnType<typeof surveyKeys.list>;
  onVisibilityNotEnabled: () => void;
  /**
   * Shows why the delete was refused (409: creatives open the survey). The list owns that dialog: the
   * optimistic removal unmounts this row before the answer arrives.
   */
  onDeleteBlocked: (blockers: TSurveyVisibilityBlocker[]) => void;
}

// Non-draft statuses that can be targeted by a status change from the list.
export const SurveyDropDownMenu = ({
  survey,
  publicDomain,
  isSurveyCreationDisabled,
  isReadOnly,
  deleteSurvey,
  updateSurveyStatus,
  archiveSurvey,
  restoreSurvey,
  renameSurvey,
  surveyVisibilityGate,
  listQueryKey,
  onVisibilityNotEnabled,
  onDeleteBlocked,
}: Readonly<SurveyDropDownMenuProps>) => {
  const { workspace } = useWorkspace();

  const { t } = useTranslation();
  const [isDeleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [isArchiveDialogOpen, setArchiveDialogOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const [isDuplicating, setIsDuplicating] = useState(false);
  const [isDropDownOpen, setIsDropDownOpen] = useState(false);
  const [isCautionDialogOpen, setIsCautionDialogOpen] = useState(false);
  const [isCopyModalOpen, setIsCopyModalOpen] = useState(false);
  const [isRenameModalOpen, setIsRenameModalOpen] = useState(false);
  const [isCollaborateModalOpen, setIsCollaborateModalOpen] = useState(false);
  const queryClient = useQueryClient();

  const openSurveyEditor = useOpenSurveyEditor();

  const surveyLink = useMemo(() => getSurveyLinkUrl(publicDomain, survey.id), [publicDomain, survey.id]);
  const isArchived = survey.archivedAt !== null;
  const canManageSurvey = !isReadOnly;
  const canCopySurvey = !isSurveyCreationDisabled;
  const canPreviewOrCopyLink = !isArchived && survey.type === "link" && survey.status !== "draft";
  // Asked only once the menu opens, so a page of surveys doesn't send a request for each.
  const isSurveyLinkPaused = useIsSurveyLinkPaused(survey.id, {
    enabled: isDropDownOpen && canPreviewOrCopyLink,
  });
  // As in the survey's header: invite-only or paused, the bare address opens nothing.
  let surveyLinkUnavailableReason: string | undefined;
  if (survey.singleUse?.enabled) {
    surveyLinkUnavailableReason = t("workspace.surveys.summary.survey_link_invite_only");
  } else if (isSurveyLinkPaused) {
    surveyLinkUnavailableReason = t("workspace.surveys.summary.survey_link_paused");
  }
  // The status changes the summary's status button offers, for writers on a survey that isn't archived.
  const statusActions = isArchived || isReadOnly ? [] : getSurveyStatusActions(survey.status);
  const isInProgress = survey.status === "inProgress";
  const canCollaborate = showVisibilityControls(surveyVisibilityGate, survey.access);
  // Anyone who sees the survey may export it, read-only members and drafts included: no gate below.
  const exportSurvey = useExportSurvey();

  const handleStatusChange = async (status: TSurveyStatus) => {
    const toastId = toast.loading(t("workspace.surveys.status_updating"));
    try {
      const from = survey.status;
      await updateSurveyStatus(survey.id, status);
      // The list's update answers with nothing, so the publish date is the one the row had.
      const publishOn = status === "paused" ? survey.publishOn : null;
      const message = getSurveyStatusToast(from, { status, publishOn }, t);
      toast.success(message ?? t("workspace.surveys.status_updated_successfully"), { id: toastId });
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("workspace.surveys.error_updating_status")), {
        id: toastId,
      });
    }
  };

  // Pausing, closing or resuming names the creatives that open the survey first.
  const statusChange = useSurveyStatusChangeWithCreatives({
    workspaceId: survey.workspaceId,
    surveyId: survey.id,
    currentStatus: survey.status,
    applyStatus: handleStatusChange,
  });

  // Archiving pauses the survey and, 30 days on, deletes it: the dialog names the creatives it affects.
  const archiveLinkedCreatives = useSurveyLinkedCreatives({
    workspaceId: survey.workspaceId,
    surveyId: survey.id,
    enabled: isArchiveDialogOpen,
  });

  const handleDeleteSurvey = async (surveyId: string) => {
    setLoading(true);

    try {
      await deleteSurvey(surveyId);
      toast.success(t("workspace.surveys.survey_deleted_successfully"));
    } catch (error) {
      const linkedCreatives = getLinkedCreativesBlockers(error);
      if (linkedCreatives) {
        setDeleteDialogOpen(false);
        onDeleteBlocked(linkedCreatives);
        return;
      }
      toast.error(getV3ApiErrorMessage(error, t("workspace.surveys.error_deleting_survey")));
    } finally {
      setLoading(false);
    }
  };

  const handleArchiveSurvey = async () => {
    setIsArchiving(true);
    const toastId = toast.loading(t("workspace.surveys.archiving_survey"));
    try {
      await archiveSurvey(survey.id);
      toast.success(t("workspace.surveys.survey_archived_successfully"), { id: toastId });
      setArchiveDialogOpen(false);
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("workspace.surveys.error_archiving_survey")), {
        id: toastId,
      });
    } finally {
      setIsArchiving(false);
    }
  };

  const handleRestoreSurvey = async () => {
    setIsDropDownOpen(false);
    const toastId = toast.loading(t("workspace.surveys.restoring_survey"));
    try {
      await restoreSurvey(survey.id);
      toast.success(t("workspace.surveys.survey_restored_successfully"), { id: toastId });
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("workspace.surveys.error_restoring_survey")), {
        id: toastId,
      });
    }
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(surveyLink);
      toast.success(t("common.copied_to_clipboard"));
    } catch (error) {
      logger.error({ err: loggableError(error) });
      toast.error(t("common.something_went_wrong_please_try_again"));
    }
  };

  const handleEditforActiveSurvey = (e: React.MouseEvent) => {
    e.preventDefault();
    setIsDropDownOpen(false);
    setIsCautionDialogOpen(true);
  };

  const handleExport = async (format: TSurveyExportFormat) => {
    setIsDropDownOpen(false);
    try {
      await exportSurvey.mutateAsync({ surveyId: survey.id, format });
    } catch (error) {
      // Aborted because the row went away or another download started: nothing to tell the user.
      if (error instanceof DOMException && error.name === "AbortError") return;
      toast.error(getV3ApiErrorMessage(error, t("workspace.surveys.export.failed")));
    }
  };

  const handleDuplicateSurvey = async () => {
    if (!workspace?.id) return;
    setIsDuplicating(true);
    setIsDropDownOpen(false);
    try {
      const copy = await copySurvey({ surveyId: survey.id, targetWorkspaceId: workspace.id });
      toast.success(t("workspace.surveys.survey_duplicated_successfully"));
      const customCssNotice = getCustomCssCopyNotice(copy, t);
      if (customCssNotice) toast.error(customCssNotice, { duration: 8000 });
      const brandKitNotice = getBrandKitCopyNotice(copy, t);
      if (brandKitNotice) toast(brandKitNotice, { duration: 8000 });
      const distributionNotice = getDistributionCopyNotice(copy, t);
      if (distributionNotice) toast(distributionNotice, { duration: 8000 });
      await queryClient.invalidateQueries({ queryKey: surveyKeys.lists() });
    } catch (error) {
      logger.error({ err: loggableError(error) });
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    } finally {
      setIsDuplicating(false);
    }
  };

  // Export sits just above Delete: after Restore for an archived survey, after Copy link otherwise.
  const exportMenu = (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger data-testid="survey-export-submenu" chevronSide="left">
        {t("workspace.surveys.export.menu")}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent sideOffset={8}>
        <DropdownMenuItem
          data-testid="export-formbricks-file"
          disabled={exportSurvey.isPending}
          onSelect={() => void handleExport("json")}>
          {t("workspace.surveys.export.formbricks_file")}
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid="export-excel-file"
          disabled={exportSurvey.isPending}
          onSelect={() => void handleExport("xlsx")}>
          {t("workspace.surveys.export.excel_file")}
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );

  return (
    <div
      id={`${survey.name.toLowerCase().split(" ").join("-")}-survey-actions`}
      data-testid="survey-dropdown-menu">
      <DropdownMenu open={isDropDownOpen} onOpenChange={setIsDropDownOpen}>
        <DropdownMenuTrigger className="z-10" asChild>
          <button
            type="button"
            data-testid="survey-dropdown-trigger"
            aria-label={t("workspace.surveys.open_options")}
            className="cursor-pointer rounded-lg border bg-white p-2 hover:bg-slate-50">
            <span className="sr-only">{t("workspace.surveys.open_options")}</span>
            <MoreVertical className="size-4" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="inline-block max-h-[var(--radix-dropdown-menu-content-available-height)] w-auto min-w-max">
          <DropdownMenuGroup>
            {isArchived && canManageSurvey && (
              <DropdownMenuItem
                data-testid="restore-survey"
                icon={<ArchiveRestoreIcon className="size-4" />}
                onSelect={(e) => {
                  e.preventDefault();
                  void handleRestoreSurvey();
                }}>
                {t("workspace.surveys.restore")}
              </DropdownMenuItem>
            )}
            {isArchived && exportMenu}
            {isArchived && canManageSurvey && <DropdownMenuSeparator />}
            {isArchived && canManageSurvey && (
              <DropdownMenuItem
                data-testid="delete-survey-forever"
                className="text-red-600 focus:text-red-600"
                icon={<TrashIcon className="size-4" />}
                onSelect={(e) => {
                  e.preventDefault();
                  setIsDropDownOpen(false);
                  setDeleteDialogOpen(true);
                }}>
                {t("common.delete")}
              </DropdownMenuItem>
            )}
            {!isArchived && canManageSurvey && (
              <DropdownMenuItem>
                <SurveyEditorLink
                  className="flex w-full items-center"
                  workspaceId={survey.workspaceId}
                  surveyId={survey.id}
                  onClick={shouldWarnBeforeEditing(survey) ? handleEditforActiveSurvey : undefined}>
                  <SquarePenIcon className="mr-2 size-4" />
                  {t("common.edit")}
                </SurveyEditorLink>
              </DropdownMenuItem>
            )}
            {!isArchived && canManageSurvey && (
              <DropdownMenuItem
                data-testid="rename-survey"
                icon={<PencilIcon className="size-4" />}
                onSelect={(e) => {
                  e.preventDefault();
                  setIsDropDownOpen(false);
                  setIsRenameModalOpen(true);
                }}>
                {t("common.rename")}
              </DropdownMenuItem>
            )}
            {canPreviewOrCopyLink && (
              <TooltipRenderer
                shouldRender={surveyLinkUnavailableReason !== undefined}
                tooltipContent={surveyLinkUnavailableReason}>
                <DropdownMenuItem
                  disabled={surveyLinkUnavailableReason !== undefined}
                  icon={<EyeIcon className="size-4" />}
                  onSelect={() => {
                    const previewUrl = new URL(surveyLink);
                    previewUrl.searchParams.set("preview", "true");
                    globalThis.window.open(previewUrl.toString(), "_blank", "noopener,noreferrer");
                  }}>
                  {t("common.preview")}
                </DropdownMenuItem>
              </TooltipRenderer>
            )}
            {canCollaborate && (
              <DropdownMenuItem
                data-testid="collaborate-survey"
                icon={<UsersIcon className="size-4" />}
                onSelect={(e) => {
                  e.preventDefault();
                  setIsDropDownOpen(false);
                  setIsCollaborateModalOpen(true);
                }}>
                {t("common.collaborate")}
              </DropdownMenuItem>
            )}
            {!isArchived && canCopySurvey && (
              <DropdownMenuItem>
                <button
                  type="button"
                  data-testid="duplicate-survey"
                  className={cn("flex w-full items-center", isDuplicating && "cursor-not-allowed opacity-50")}
                  disabled={isDuplicating}
                  onClick={(e) => {
                    e.preventDefault();
                    void handleDuplicateSurvey();
                  }}>
                  <CopyIcon className="mr-2 size-4" />
                  {t("common.duplicate")}
                </button>
              </DropdownMenuItem>
            )}
            {statusActions.map(({ action, to }) => {
              const Icon = SURVEY_STATUS_ACTION_ICONS[action];
              return (
                <DropdownMenuItem
                  key={action}
                  data-testid={`survey-status-action-${action}`}
                  onSelect={(e) => {
                    // Closed by hand, so the loading toast plays in the page chrome.
                    e.preventDefault();
                    setIsDropDownOpen(false);
                    void statusChange.requestStatusChange(to);
                  }}>
                  <Icon className="size-4" />
                  {getSurveyStatusActionLabel(action, t)}
                </DropdownMenuItem>
              );
            })}
            {!isArchived && canCopySurvey && workspace?.organizationId && (
              <DropdownMenuItem
                data-testid="copy-to-workspace"
                onSelect={(e) => {
                  e.preventDefault();
                  setIsDropDownOpen(false);
                  setIsCopyModalOpen(true);
                }}>
                <ArrowRightLeftIcon className="size-4" />
                {t("workspace.surveys.copy_to")}
              </DropdownMenuItem>
            )}
            {canPreviewOrCopyLink && (
              <TooltipRenderer
                shouldRender={surveyLinkUnavailableReason !== undefined}
                tooltipContent={surveyLinkUnavailableReason}>
                <DropdownMenuItem
                  data-testid="copy-link"
                  disabled={surveyLinkUnavailableReason !== undefined}
                  icon={<LinkIcon className="size-4" />}
                  onSelect={() => void handleCopyLink()}>
                  {t("common.copy_link")}
                </DropdownMenuItem>
              </TooltipRenderer>
            )}
            {!isArchived && exportMenu}
            {!isArchived && canManageSurvey && (
              <DropdownMenuItem
                data-testid="archive-survey"
                icon={<ArchiveIcon className="size-4" />}
                onSelect={(e) => {
                  e.preventDefault();
                  setIsDropDownOpen(false);
                  setArchiveDialogOpen(true);
                }}>
                {t("workspace.surveys.archive")}
              </DropdownMenuItem>
            )}
            {!isArchived && canManageSurvey && <DropdownMenuSeparator />}
            {!isArchived && canManageSurvey && (
              <DropdownMenuItem
                data-testid="delete-survey"
                className="text-red-600 focus:text-red-600"
                icon={<TrashIcon className="size-4" />}
                onSelect={(e) => {
                  e.preventDefault();
                  setIsDropDownOpen(false);
                  setDeleteDialogOpen(true);
                }}>
                {t("common.delete")}
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      {canManageSurvey && (
        <DeleteDialog
          deleteWhat={t("common.mid_sentence.survey")}
          open={isDeleteDialogOpen}
          setOpen={setDeleteDialogOpen}
          onDelete={() => handleDeleteSurvey(survey.id)}
          text={t("workspace.surveys.delete_survey_and_responses_warning")}
          isDeleting={loading}
        />
      )}

      {!isArchived && canManageSurvey && (
        <ConfirmationModal
          open={isArchiveDialogOpen}
          setOpen={setArchiveDialogOpen}
          title={t("workspace.surveys.archive_survey")}
          description={
            isInProgress
              ? t("workspace.surveys.archive_survey_description_in_progress")
              : t("workspace.surveys.archive_survey_description")
          }
          body={
            <div className="space-y-3 whitespace-normal">
              {/* Dialog content mounts only while open, so the retention request waits for the dialog. */}
              <ArchiveSurveyRetentionWarning surveyId={survey.id} />
              <LinkedItemsAlert
                title={t("workspace.creatives.survey_side.archive_note_title")}
                description={t("workspace.creatives.survey_side.archive_note")}
                names={archiveLinkedCreatives.map(({ name }) => name)}
              />
            </div>
          }
          buttonText={isInProgress ? t("workspace.surveys.stop_and_archive") : t("common.archive")}
          buttonLoading={isArchiving}
          onConfirm={handleArchiveSurvey}
          hideCloseButton={isInProgress}
          closeOnOutsideClick={!isInProgress}
        />
      )}

      {statusActions.length > 0 && <SurveyStatusChangeDialog {...statusChange.dialog} />}

      {!isArchived && canManageSurvey && (
        <RenameSurveyModal
          open={isRenameModalOpen}
          setOpen={setIsRenameModalOpen}
          surveyId={survey.id}
          surveyName={survey.name}
          renameSurvey={renameSurvey}
        />
      )}

      {canCollaborate && (
        <CollaborateModal
          open={isCollaborateModalOpen}
          setOpen={setIsCollaborateModalOpen}
          surveyId={survey.id}
          listQueryKey={listQueryKey}
          onVisibilityNotEnabled={onVisibilityNotEnabled}
        />
      )}

      {canCopySurvey && workspace?.id && workspace.organizationId && (
        <CopySurveyModal
          open={isCopyModalOpen}
          setOpen={setIsCopyModalOpen}
          surveyId={survey.id}
          currentWorkspaceId={workspace.id}
          organizationId={workspace.organizationId}
        />
      )}

      {canManageSurvey && shouldWarnBeforeEditing(survey) && (
        <EditPublicSurveyAlertDialog
          open={isCautionDialogOpen}
          setOpen={setIsCautionDialogOpen}
          isLoading={loading}
          primaryButtonAction={() => {
            setIsCautionDialogOpen(false);
            openSurveyEditor({ workspaceId: survey.workspaceId, surveyId: survey.id });
          }}
          primaryButtonText={t("common.edit")}
          secondaryButtonAction={() => setIsCautionDialogOpen(false)}
          secondaryButtonText={t("common.cancel")}
        />
      )}
    </div>
  );
};
