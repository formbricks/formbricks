import "server-only";
import { requireSessionWorkspaceAccess } from "@/app/api/v3/lib/auth";
import { problemForbidden, successResponse } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { MAX_FILE_UPLOAD_SIZES } from "@/lib/constants";
import { getOrganization } from "@/lib/organization/service";
import { getBiggerUploadFileSizePermission } from "@/modules/ee/license-check/lib/utils";

const BYTES_PER_MB = 1024 * 1024;

/** The cap the survey editor offers for a file upload question's size limit. */
export type TFileUploadLimitResource = { maxFileSizeMB: number };

/**
 * `GET /api/internal/workspaces/{workspaceId}/file-upload-limit`: the file size cap the survey editor
 * offers. Anyone who can read the workspace may ask: the answer is one number derived from the plan, never
 * the billing record, so members who may not see billing still get their plan's real cap. It follows the
 * same `uploads-1gb` access (E12) and the same sizes as the upload route itself.
 */
export async function getFileUploadLimitOperation({
  authentication,
  workspaceId,
  requestId,
  instance,
}: {
  authentication: TV3Authentication;
  workspaceId: string;
  requestId: string;
  instance?: string;
}): Promise<Response> {
  const access = await requireSessionWorkspaceAccess(
    authentication,
    workspaceId,
    "read",
    requestId,
    instance
  );
  if (access instanceof Response) return access;

  const organization = await getOrganization(access.organizationId);
  // Authorized for an organization that is gone by now: the same 403 as one the caller can't see.
  if (!organization) return problemForbidden(requestId, undefined, instance);

  const isBiggerUploadAllowed = await getBiggerUploadFileSizePermission(organization.id);
  const maxFileSizeBytes = isBiggerUploadAllowed ? MAX_FILE_UPLOAD_SIZES.big : MAX_FILE_UPLOAD_SIZES.standard;
  const resource: TFileUploadLimitResource = { maxFileSizeMB: maxFileSizeBytes / BYTES_PER_MB };
  return successResponse(resource, { requestId });
}
