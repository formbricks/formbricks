import "server-only";
import { problemConflict, problemForbidden, problemUnprocessableContent } from "@/app/api/v3/lib/response";
import {
  ContactDirectoryArchiveHasWorkspacesError,
  ContactDirectoryArchivedError,
  ContactDirectoryChangedError,
  ContactDirectoryContentsNotWritableError,
  ContactDirectoryNameRequiredError,
  ContactDirectoryNameTakenError,
  ContactDirectoryNotFoundError,
  ContactDirectoryPauseUnwritableSurveysError,
  ContactDirectoryWorkspaceHasTargetedSurveysError,
  ContactDirectoryWorkspacesInOtherDirectoryError,
  ContactDirectoryWorkspacesNotFoundError,
  ContactDirectoryWorkspacesNotMovableError,
} from "@/modules/ee/contacts/directories/lib/directory-errors";

/**
 * The problem for a rule error of the contact directory service, or null for any other error. One mapping
 * for `/api/internal/contact-directories` and `/api/v3/contact-directories`, so the app and the public API
 * answer a broken rule the same way. A directory that isn't there answers 403, never 404.
 */
export const contactDirectoryErrorToProblem = (
  error: unknown,
  requestId: string,
  instance?: string
): Response | null => {
  if (error instanceof ContactDirectoryNameRequiredError) {
    return problemUnprocessableContent(requestId, error.message, {
      instance,
      code: "contact_directory_name_required",
      invalid_params: [{ name: "name", reason: error.message, code: "missing_required_field" }],
    });
  }
  if (error instanceof ContactDirectoryNameTakenError) {
    return problemConflict(requestId, error.message, instance, { code: "contact_directory_name_taken" });
  }
  if (error instanceof ContactDirectoryWorkspacesNotFoundError) {
    return problemUnprocessableContent(requestId, error.message, {
      instance,
      invalid_params: [{ name: "workspaceIds", reason: error.message, code: "invalid_reference" }],
    });
  }
  if (error instanceof ContactDirectoryWorkspacesNotMovableError) {
    return problemConflict(requestId, error.message, instance, {
      code: "contact_directory_workspace_not_movable",
      details: { workspaceIds: error.workspaceIds },
    });
  }
  if (error instanceof ContactDirectoryWorkspacesInOtherDirectoryError) {
    return problemConflict(requestId, error.message, instance, {
      code: "contact_directory_workspace_in_other_directory",
      details: { workspaceIds: error.workspaceIds },
    });
  }
  if (error instanceof ContactDirectoryArchivedError) {
    return problemConflict(requestId, error.message, instance, { code: "contact_directory_archived" });
  }
  if (error instanceof ContactDirectoryArchiveHasWorkspacesError) {
    return problemConflict(requestId, error.message, instance, {
      code: "contact_directory_archive_has_workspaces",
    });
  }
  if (error instanceof ContactDirectoryWorkspaceHasTargetedSurveysError) {
    return problemConflict(requestId, error.message, instance, {
      code: "contact_directory_workspace_has_targeted_surveys",
      details: {
        workspaceId: error.workspaceId,
        targetedSurveys: error.surveys,
        totalCount: error.totalCount,
        hiddenCount: error.hiddenCount,
      },
    });
  }
  if (error instanceof ContactDirectoryChangedError) {
    const currentUpdatedAt = error.currentUpdatedAt.toISOString();
    return problemConflict(
      requestId,
      `The contact directory changed since it was last read; updatedAt is now ${currentUpdatedAt}. Re-read the contact directory and retry.`,
      instance,
      { details: { expectedUpdatedAt: error.expectedUpdatedAt.toISOString(), currentUpdatedAt } }
    );
  }
  if (error instanceof ContactDirectoryPauseUnwritableSurveysError) {
    return problemForbidden(requestId, error.message, instance);
  }
  if (
    error instanceof ContactDirectoryNotFoundError ||
    error instanceof ContactDirectoryContentsNotWritableError
  ) {
    return problemForbidden(requestId, undefined, instance);
  }
  return null;
};
