"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { logger } from "@formbricks/logger";
import { TWorkspace } from "@formbricks/types/workspace";
import {
  FORMBRICKS_ENVIRONMENT_ID_LS,
  FORMBRICKS_WORKSPACE_ID_LS,
  removeLocalStorage,
  writeLocalStorage,
} from "@/lib/localStorage";
import { loggableError } from "@/lib/utils/loggable-error";
import { truncate } from "@/lib/utils/strings";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Alert, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { DeleteDialog } from "@/modules/ui/components/delete-dialog";
import { Input } from "@/modules/ui/components/input";
import { hasMatchingWorkspaceDeleteConfirmation } from "@/modules/workspaces/settings/general/lib/delete-workspace-confirmation";
import { deleteWorkspaceWithConfirmation } from "@/modules/workspaces/settings/lib/api-client";

interface DeleteWorkspaceRenderProps {
  isDeleteDisabled: boolean;
  isOwnerOrManager: boolean;
  currentWorkspace: TWorkspace;
  /** Set when this is the last workspace of its contact directory: deleting it leaves the directory empty. */
  emptiedContactDirectoryName?: string | null;
}

export const DeleteWorkspaceRender = ({
  isDeleteDisabled,
  isOwnerOrManager,
  currentWorkspace,
  emptiedContactDirectoryName,
}: Readonly<DeleteWorkspaceRenderProps>) => {
  const { t } = useTranslation();
  const router = useRouter();
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [confirmationName, setConfirmationName] = useState("");
  const hasValidConfirmation = hasMatchingWorkspaceDeleteConfirmation(
    confirmationName,
    currentWorkspace.name
  );

  const handleDeleteDialogOpenChange = (open: boolean) => {
    if (!open) {
      setConfirmationName("");
    }
    setIsDeleteDialogOpen(open);
  };

  const handleDeleteWorkspace = async () => {
    if (!hasValidConfirmation) {
      return;
    }

    try {
      setIsDeleting(true);
      // Destination resolved by the server, after the deletion: a workspace of this organization (or its
      // onboarding flow), and only "/" when the organization has none left. Never "/" otherwise — that
      // route resolves the last-visited workspace across every organization and would drop members of
      // multiple organizations into an unrelated one.
      const { destination } = await deleteWorkspaceWithConfirmation(currentWorkspace.id, confirmationName);

      if (destination.workspaceId) {
        writeLocalStorage(FORMBRICKS_WORKSPACE_ID_LS, destination.workspaceId);
        // Keep legacy environment ID in sync for backward compatibility with old SDK clients
        writeLocalStorage(FORMBRICKS_ENVIRONMENT_ID_LS, destination.workspaceId);
      } else {
        removeLocalStorage(FORMBRICKS_WORKSPACE_ID_LS);
        removeLocalStorage(FORMBRICKS_ENVIRONMENT_ID_LS);
      }

      toast.success(t("workspace.general.workspace_deleted_successfully"));
      router.push(destination.path);
    } catch (error) {
      logger.error(
        { err: loggableError(error), workspaceId: currentWorkspace.id },
        "Workspace deletion failed"
      );
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
      handleDeleteDialogOpenChange(false);
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div>
      {!isDeleteDisabled && (
        <div className="space-y-2">
          <p className="text-sm text-slate-900">
            {t("workspace.general.delete_workspace_name_includes_surveys_responses_people_and_more", {
              workspaceName: truncate(currentWorkspace.name, 30),
            })}{" "}
            <strong>{t("workspace.general.this_action_cannot_be_undone")}</strong>
          </p>
          <Button disabled={isDeleteDisabled} variant="secondary" onClick={() => setIsDeleteDialogOpen(true)}>
            {t("common.delete_what", { deleteWhat: t("common.mid_sentence.workspace") })}
          </Button>
        </div>
      )}

      {isDeleteDisabled && (
        <Alert variant="warning" alertRole="status">
          <AlertDescription>
            {!isOwnerOrManager
              ? t("workspace.general.only_owners_or_managers_can_delete_workspaces")
              : t("workspace.general.cannot_delete_only_workspace")}
          </AlertDescription>
        </Alert>
      )}

      <DeleteDialog
        deleteWhat={t("common.mid_sentence.workspace")}
        open={isDeleteDialogOpen}
        setOpen={handleDeleteDialogOpenChange}
        onDelete={handleDeleteWorkspace}
        text={t("workspace.general.delete_workspace_confirmation", {
          workspaceName: truncate(currentWorkspace.name, 30),
        })}
        isDeleting={isDeleting}
        disabled={!hasValidConfirmation}>
        <div className="space-y-4 py-5">
          {emptiedContactDirectoryName ? (
            <Alert variant="warning" alertRole="status">
              <AlertTitle>
                {t("workspace.general.delete_workspace_empties_contact_directory", {
                  directoryName: emptiedContactDirectoryName,
                })}
              </AlertTitle>
            </Alert>
          ) : null}
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await handleDeleteWorkspace();
            }}>
            <label htmlFor="deleteWorkspaceConfirmation">
              {t("workspace.general.delete_workspace_confirmation_name", {
                workspaceName: currentWorkspace.name,
              })}
            </label>
            <Input
              value={confirmationName}
              onChange={(e) => setConfirmationName(e.target.value)}
              placeholder={currentWorkspace.name}
              className="mt-2"
              type="text"
              id="deleteWorkspaceConfirmation"
              name="deleteWorkspaceConfirmation"
            />
          </form>
        </div>
      </DeleteDialog>
    </div>
  );
};
