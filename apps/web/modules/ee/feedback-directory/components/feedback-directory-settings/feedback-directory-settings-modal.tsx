"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { CircleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { FormProvider, SubmitHandler, useForm, useWatch } from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { TOrganizationRole } from "@formbricks/types/memberships";
import { getAccessFlags } from "@/lib/membership/utils";
import { getV3ApiErrorReason } from "@/modules/api/lib/v3-client";
import { ArchiveFeedbackDirectory } from "@/modules/ee/feedback-directory/components/feedback-directory-settings/archive-feedback-directory";
import {
  DashboardViewerAccessSection,
  type TDashboardViewerAccessHandle,
} from "@/modules/ee/feedback-directory/components/feedback-directory-settings/dashboard-viewer-access-section";
import { PurgeFeedbackDirectoryData } from "@/modules/ee/feedback-directory/components/feedback-directory-settings/purge-feedback-directory-data";
import {
  type TTopicTaxonomySettingsHandle,
  TopicTaxonomySettingsSection,
} from "@/modules/ee/feedback-directory/components/feedback-directory-settings/topic-taxonomy-settings-section";
import { FeedbackDirectoryQueryClientProvider } from "@/modules/ee/feedback-directory/components/query-client-provider";
import { createFeedbackDataset, updateFeedbackDataset } from "@/modules/ee/feedback-directory/lib/api-client";
import { getWorkspaceAccessConflictState } from "@/modules/ee/feedback-directory/lib/workspace-access-conflicts";
import {
  TFeedbackDirectoryDetails,
  TFeedbackDirectoryUpdateInput,
  TWorkspaceFeedbackDirectoryAccess,
  ZFeedbackDirectoryUpdateInput,
  getTranslatedFeedbackDirectoryError,
} from "@/modules/ee/feedback-directory/types/feedback-directory";
import { TOrganizationWorkspace } from "@/modules/ee/teams/team-list/types/workspace";
import { Alert, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { FormControl, FormError, FormField, FormItem, FormLabel } from "@/modules/ui/components/form";
import { IdBadge } from "@/modules/ui/components/id-badge";
import { Input } from "@/modules/ui/components/input";
import { MultiSelect } from "@/modules/ui/components/multi-select";
import { Muted } from "@/modules/ui/components/typography";

interface FeedbackDirectorySettingsModalProps {
  open: boolean;
  setOpen: React.Dispatch<React.SetStateAction<boolean>>;
  directory?: TFeedbackDirectoryDetails;
  organizationId: string;
  orgWorkspaces: TOrganizationWorkspace[];
  workspaceAccessByWorkspace: TWorkspaceFeedbackDirectoryAccess[];
  membershipRole: TOrganizationRole;
  /** Access Control and Dashboards: the plan Dashboard Viewer access needs (ENG-7476). */
  isDashboardViewerAccessEnabled?: boolean;
  /** The organization's AI tools; off means topic automation can only be switched off. */
  isAIEnabled?: boolean;
}

export const FeedbackDirectorySettingsModal = ({
  open,
  setOpen,
  directory,
  organizationId,
  orgWorkspaces,
  workspaceAccessByWorkspace,
  membershipRole,
  isDashboardViewerAccessEnabled = false,
  isAIEnabled = false,
}: Readonly<FeedbackDirectorySettingsModalProps>) => {
  const { t } = useTranslation();
  const { isOwner, isManager } = getAccessFlags(membershipRole);
  const isOwnerOrManager = isOwner || isManager;
  const router = useRouter();
  const isEdit = !!directory;

  const [confirmAddDialogOpen, setConfirmAddDialogOpen] = useState(false);
  const [pendingAddData, setPendingAddData] = useState<TFeedbackDirectoryUpdateInput | null>(null);
  const [addedWorkspaceIds, setAddedWorkspaceIds] = useState<string[]>([]);
  // Dashboard Viewer access is edited in its own section but saved with this dialog's Save.
  const viewerAccessRef = useRef<TDashboardViewerAccessHandle>(null);
  // Topic taxonomy settings live in Hub, edited here and saved with this dialog's Save.
  const topicSettingsRef = useRef<TTopicTaxonomySettingsHandle>(null);

  const workspaceAccessMap = useMemo(
    () => new Map(workspaceAccessByWorkspace.map((assignment) => [assignment.workspaceId, assignment])),
    [workspaceAccessByWorkspace]
  );

  const workspaceOptions = useMemo(
    () =>
      orgWorkspaces
        .map((workspace) => {
          const assignment = workspaceAccessMap.get(workspace.id);
          const isAssignedToDifferentDirectory = Boolean(
            assignment && assignment.feedbackDirectoryId !== directory?.id
          );

          return {
            value: workspace.id,
            label: workspace.name,
            disabled: isAssignedToDifferentDirectory,
          };
        })
        .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" })),
    [orgWorkspaces, workspaceAccessMap, directory?.id]
  );

  const workspaceConflictInput = useMemo(
    () => ({
      orgWorkspaces,
      workspaceAccessByWorkspace,
      currentDirectoryId: directory?.id,
    }),
    [orgWorkspaces, workspaceAccessByWorkspace, directory?.id]
  );

  const workspaceConflictState = useMemo(
    () => getWorkspaceAccessConflictState(workspaceConflictInput),
    [workspaceConflictInput]
  );

  const initialWorkspaceIds = useMemo(
    () => directory?.workspaces.map((workspace) => workspace.workspaceId) ?? [],
    [directory?.workspaces]
  );

  const form = useForm<TFeedbackDirectoryUpdateInput>({
    defaultValues: {
      name: directory?.name ?? "",
      workspaceIds: initialWorkspaceIds,
    },
    mode: "onChange",
    resolver: zodResolver(ZFeedbackDirectoryUpdateInput),
  });

  const {
    control,
    handleSubmit,
    formState: { isSubmitting },
    setValue,
    reset,
  } = form;
  const watchedWorkspaceIds = useWatch({ control, name: "workspaceIds" });
  const selectedWorkspaceIds = useMemo(() => watchedWorkspaceIds ?? [], [watchedWorkspaceIds]);

  const workspaceNameById = useMemo(() => {
    const map = new Map(orgWorkspaces.map((workspace) => [workspace.id, workspace.name]));
    directory?.workspaces.forEach((workspace) => {
      if (!map.has(workspace.workspaceId)) {
        map.set(workspace.workspaceId, workspace.workspaceName);
      }
    });
    return map;
  }, [orgWorkspaces, directory?.workspaces]);

  // Feedback sources that would be orphaned by deselecting their workspace. Removing such a
  // workspace is blocked because the DB anchors each source to a live directory<->workspace
  // assignment (ENG-1148); the source must be deleted first.
  const blockedRemovals = useMemo(() => {
    if (!directory) {
      return [];
    }
    const removedWorkspaceIds = initialWorkspaceIds.filter((id) => !selectedWorkspaceIds.includes(id));
    if (removedWorkspaceIds.length === 0) {
      return [];
    }
    return directory.feedbackSources.filter((source) => removedWorkspaceIds.includes(source.workspaceId));
  }, [directory, initialWorkspaceIds, selectedWorkspaceIds]);

  const closeModal = () => {
    setConfirmAddDialogOpen(false);
    setPendingAddData(null);
    setAddedWorkspaceIds([]);
    reset();
    setOpen(false);
  };

  const submitDirectory = async (data: TFeedbackDirectoryUpdateInput) => {
    try {
      if (isEdit && directory) {
        // Dashboard Viewer access first: its write is checked against the dataset's `updatedAt`, which the
        // dataset update below changes. The section reports its own failure (a conflict, a refused field);
        // the dialog stays open and nothing else is saved.
        if (viewerAccessRef.current && !(await viewerAccessRef.current.save())) {
          return false;
        }
        if (topicSettingsRef.current && !(await topicSettingsRef.current.save())) {
          return false;
        }
        await updateFeedbackDataset(directory.id, { name: data.name, workspaceIds: data.workspaceIds });
      } else {
        await createFeedbackDataset(organizationId, {
          name: data.name ?? "",
          workspaceIds: data.workspaceIds,
        });
      }
    } catch (error) {
      toast.error(
        getTranslatedFeedbackDirectoryError(
          getV3ApiErrorReason(error, t("common.something_went_wrong_please_try_again")),
          t
        )
      );
      return false;
    }

    toast.success(
      isEdit
        ? t("workspace.settings.feedback_directories.directory_updated_successfully")
        : t("workspace.settings.feedback_directories.directory_created_successfully")
    );
    closeModal();
    // The directory list is server-rendered; re-render it.
    router.refresh();
    return true;
  };

  const handleConfirmAddAndContinue = async () => {
    if (!pendingAddData) return;

    setConfirmAddDialogOpen(false);
    setAddedWorkspaceIds([]);

    const data = pendingAddData;
    setPendingAddData(null);

    await submitDirectory(data);
  };

  const handleSubmitForm: SubmitHandler<TFeedbackDirectoryUpdateInput> = async (data) => {
    // Removing a workspace that still owns feedback sources is blocked (see blockedRemovals).
    if (blockedRemovals.length > 0) {
      return;
    }
    // An invalid Dashboard Viewer access edit stops the save before anything is written.
    const viewerAccessError = viewerAccessRef.current?.validate() ?? null;
    if (viewerAccessError) {
      toast.error(viewerAccessError);
      return;
    }

    const updatedWorkspaceIds = data.workspaceIds ?? [];
    const newlyAddedWorkspaceIds = updatedWorkspaceIds.filter(
      (workspaceId) => !initialWorkspaceIds.includes(workspaceId)
    );

    if (newlyAddedWorkspaceIds.length > 0) {
      setPendingAddData(data);
      setAddedWorkspaceIds(newlyAddedWorkspaceIds);
      setConfirmAddDialogOpen(true);
      return;
    }

    await submitDirectory(data);
  };

  return (
    <Dialog open={open} onOpenChange={(newOpen) => (newOpen ? setOpen(true) : closeModal())}>
      <DialogContent>
        <DialogHeader className="pb-4">
          <DialogTitle>
            {isEdit
              ? t("workspace.settings.feedback_directories.directory_settings_title", {
                  directoryName: directory.name,
                })
              : t("workspace.settings.feedback_directories.create_feedback_directory")}
          </DialogTitle>
          <DialogDescription>
            {isEdit
              ? t("workspace.settings.feedback_directories.directory_settings_description")
              : t("workspace.settings.feedback_directories.create_feedback_directory_description")}
          </DialogDescription>
        </DialogHeader>
        <FormProvider {...form}>
          <form className="contents space-y-4" onSubmit={handleSubmit(handleSubmitForm)}>
            <DialogBody className="grow space-y-6 overflow-y-auto">
              <FormField
                control={control}
                name="name"
                render={({ field, fieldState: { error } }) => (
                  <FormItem>
                    <FormLabel>{t("workspace.settings.feedback_directories.directory_name")}</FormLabel>
                    <FormControl>
                      <Input
                        type="text"
                        placeholder={t("workspace.settings.feedback_directories.directory_name_placeholder")}
                        {...field}
                        disabled={!isOwnerOrManager}
                      />
                    </FormControl>
                    {error?.message && (
                      <FormError className="text-left">
                        {getTranslatedFeedbackDirectoryError(error.message, t)}
                      </FormError>
                    )}
                  </FormItem>
                )}
              />

              <div className="space-y-2">
                <FormLabel>{t("workspace.settings.feedback_directories.workspace_access")}</FormLabel>
                <Muted className="block text-xs text-slate-500">
                  {t("workspace.settings.feedback_directories.assign_workspaces_description")}
                </Muted>
                <MultiSelect
                  options={workspaceOptions}
                  value={selectedWorkspaceIds}
                  onChange={(selected) => {
                    setValue("workspaceIds", selected, { shouldDirty: true });
                  }}
                  disabled={!isOwnerOrManager}
                  placeholder={t("workspace.settings.feedback_directories.select_workspaces_placeholder")}
                  containerClassName="focus-within:ring-0 focus-within:ring-offset-0"
                />
                {workspaceConflictState.showBlockedExplanation && (
                  <Alert variant="info" className="items-start" alertRole="status">
                    <div className="min-w-0 space-y-1">
                      <AlertTitle className="truncate">
                        {t("workspace.settings.feedback_directories.no_unassigned_workspaces_title")}
                      </AlertTitle>
                      <AlertDescription className="overflow-visible whitespace-normal">
                        <p>
                          {t("workspace.settings.feedback_directories.no_unassigned_workspaces_description")}
                        </p>
                        <ul className="mt-1 list-disc space-y-0.5 pl-4">
                          {workspaceConflictState.conflictDetails.map((conflict) => (
                            <li key={conflict.workspaceId}>
                              {t("workspace.settings.feedback_directories.workspace_assigned_to_directory", {
                                workspaceName: conflict.workspaceName,
                                directoryName: conflict.feedbackDirectoryName,
                              })}
                            </li>
                          ))}
                        </ul>
                      </AlertDescription>
                    </div>
                  </Alert>
                )}
                {blockedRemovals.length > 0 && (
                  <Alert variant="error" className="items-start">
                    <div className="min-w-0 space-y-1">
                      <AlertTitle className="truncate">
                        {t("workspace.settings.feedback_directories.workspace_removal_blocked_title")}
                      </AlertTitle>
                      <AlertDescription className="overflow-visible whitespace-normal">
                        <p>
                          {t("workspace.settings.feedback_directories.workspace_removal_blocked_description")}
                        </p>
                        <ul className="mt-1 list-disc space-y-0.5 pl-4">
                          {blockedRemovals.map((source) => (
                            <li key={source.id}>
                              {source.name} · {source.workspaceName}{" "}
                              <a
                                className="font-medium text-slate-700 hover:text-slate-900 hover:underline"
                                href={`/workspaces/${source.workspaceId}/unify/sources`}>
                                {t("common.view")}
                              </a>
                            </li>
                          ))}
                        </ul>
                      </AlertDescription>
                    </div>
                  </Alert>
                )}
              </div>

              {isEdit && isDashboardViewerAccessEnabled && (
                <FeedbackDirectoryQueryClientProvider>
                  <DashboardViewerAccessSection
                    ref={viewerAccessRef}
                    datasetId={directory.id}
                    workspaceId={initialWorkspaceIds[0]}
                    organizationId={organizationId}
                    canEdit={isOwnerOrManager}
                  />
                </FeedbackDirectoryQueryClientProvider>
              )}

              {isEdit && initialWorkspaceIds[0] && (
                <FeedbackDirectoryQueryClientProvider>
                  <TopicTaxonomySettingsSection
                    ref={topicSettingsRef}
                    datasetId={directory.id}
                    workspaceId={initialWorkspaceIds[0]}
                    canEdit={isOwnerOrManager}
                    canEnable={isAIEnabled}
                  />
                </FeedbackDirectoryQueryClientProvider>
              )}

              {isEdit && (
                <div className="space-y-2">
                  <FormLabel>{t("workspace.unify.sources")}</FormLabel>
                  <Muted className="block text-xs text-slate-500">
                    {t("workspace.settings.feedback_directories.feedback_sources_description")}
                  </Muted>
                  {directory.feedbackSources.length === 0 ? (
                    <p className="rounded-md border border-dashed border-slate-200 p-3 text-center text-sm text-slate-400">
                      {t("workspace.settings.feedback_directories.no_feedback_sources")}
                    </p>
                  ) : (
                    <ul className="space-y-2">
                      {directory.feedbackSources.map((c) => (
                        <li
                          key={c.id}
                          className="flex items-center justify-between rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
                          <div>
                            <p className="font-medium text-slate-900">{c.name}</p>
                            <p className="text-xs text-slate-500">
                              {c.type} · {c.workspaceName}
                            </p>
                          </div>
                          <a
                            className="text-xs font-medium text-slate-700 hover:text-slate-900 hover:underline"
                            href={`/workspaces/${c.workspaceId}/unify/sources`}>
                            {t("common.view")}
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {isEdit && (
                <IdBadge
                  id={directory.id}
                  label={t("workspace.settings.feedback_directories.directory_id")}
                  variant="column"
                />
              )}
            </DialogBody>
            <DialogFooter>
              {isEdit && (
                <div className="flex w-full flex-row gap-x-2">
                  <ArchiveFeedbackDirectory
                    directoryId={directory.id}
                    onArchive={closeModal}
                    isOwnerOrManager={isOwnerOrManager}
                  />
                  <FeedbackDirectoryQueryClientProvider>
                    <PurgeFeedbackDirectoryData
                      directoryId={directory.id}
                      directoryName={directory.name}
                      onPurge={closeModal}
                      isOwnerOrManager={isOwnerOrManager}
                    />
                  </FeedbackDirectoryQueryClientProvider>
                </div>
              )}
              <Button type="button" variant="secondary" onClick={closeModal}>
                {t("common.cancel")}
              </Button>
              <Button
                type="submit"
                size="default"
                loading={isSubmitting}
                disabled={!isOwnerOrManager || blockedRemovals.length > 0}>
                {isEdit ? t("common.save") : t("common.create")}
              </Button>
            </DialogFooter>
          </form>
        </FormProvider>
      </DialogContent>

      {confirmAddDialogOpen && (
        <Dialog open={confirmAddDialogOpen} onOpenChange={setConfirmAddDialogOpen}>
          <DialogContent width="narrow" hideCloseButton={true} disableCloseOnOutsideClick={true}>
            <DialogHeader>
              <div className="flex items-center gap-2">
                <CircleAlert className="size-4 text-red-600" />
                <DialogTitle>
                  {t("workspace.settings.feedback_directories.grant_workspace_access_title")}
                </DialogTitle>
              </div>
            </DialogHeader>
            <DialogBody className="space-y-3">
              <p className="text-sm text-slate-700">
                {t("workspace.settings.feedback_directories.grant_workspace_access_warning", {
                  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an emptied name field falls back to the saved name
                  directoryName: form.watch("name") || directory?.name || "",
                })}
              </p>
              <div className="space-y-1">
                <p className="text-sm font-medium text-slate-900">
                  {t("workspace.settings.feedback_directories.workspaces_being_added")}
                </p>
                <ul className="list-disc space-y-0.5 pl-5 text-sm text-slate-700">
                  {addedWorkspaceIds.map((id) => (
                    <li key={id}>{workspaceNameById.get(id) ?? id}</li>
                  ))}
                </ul>
              </div>
              {isEdit && initialWorkspaceIds.length > 0 && (
                <div className="space-y-1">
                  <p className="text-sm font-medium text-slate-900">
                    {t("workspace.settings.feedback_directories.workspaces_already_linked")}
                  </p>
                  <ul className="list-disc space-y-0.5 pl-5 text-sm text-slate-700">
                    {initialWorkspaceIds.map((id) => (
                      <li key={id}>{workspaceNameById.get(id) ?? id}</li>
                    ))}
                  </ul>
                </div>
              )}
            </DialogBody>
            <DialogFooter>
              <Button
                variant="secondary"
                onClick={() => {
                  setConfirmAddDialogOpen(false);
                  setPendingAddData(null);
                  setAddedWorkspaceIds([]);
                }}
                disabled={isSubmitting}>
                {t("common.cancel")}
              </Button>
              <Button onClick={handleConfirmAddAndContinue} loading={isSubmitting}>
                {t("workspace.settings.feedback_directories.grant_access_confirm")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </Dialog>
  );
};
