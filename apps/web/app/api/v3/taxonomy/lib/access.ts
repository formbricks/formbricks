import "server-only";
import { prisma } from "@formbricks/database";
import { resolveWorkspaceFeedbackTenant } from "@/app/api/v3/feedbackRecords/lib/access";
import { problemForbidden } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { getAuthorizationSurface } from "@/lib/authorization/context";
import { getIsTopicLabelingEnabled } from "@/modules/ee/unify-feedback/topics-subtopics/lib/entitlement";
import { canApiKeyMutateFeedbackDirectoryRecords } from "@/modules/hub/feedback-records-gateway-authz";

/** Resolve the assigned dataset first, then require the shared combined Topic labeling entitlement. */
export async function requireTopicDirectoryAccess(
  params: {
    authentication: TV3Authentication;
    workspaceId: string;
    datasetId: string;
    requestId: string;
    instance: string;
  },
  minPermission: "read" | "manage" = "read"
) {
  const result = await resolveWorkspaceFeedbackTenant({ ...params, minPermission });
  if (!result.ok) return result;
  // Retain ENG-2189's machine boundary. Delegated human management does not widen credentials.
  const machine =
    Boolean(params.authentication && "apiKeyId" in params.authentication) ||
    getAuthorizationSurface() === "mcp";
  if (minPermission === "manage" && machine) {
    const links = await prisma.feedbackDirectoryWorkspace.findMany({
      where: {
        feedbackDirectoryId: result.tenantId,
        feedbackDirectory: { organizationId: result.organizationId, isArchived: false },
      },
      select: { workspaceId: true },
      take: 2,
    });
    if (
      !canApiKeyMutateFeedbackDirectoryRecords(links.map((link) => link.workspaceId)) ||
      links[0]?.workspaceId !== result.workspaceId
    ) {
      return {
        ok: false,
        response: problemForbidden(
          params.requestId,
          "Machine credentials can manage Topics only in a Feedback Dataset assigned exclusively to the selected workspace.",
          params.instance
        ),
      } as const;
    }
  }
  if (!(await getIsTopicLabelingEnabled(result.organizationId))) {
    return {
      ok: false,
      response: problemForbidden(
        params.requestId,
        "Topic labeling requires Feedback Datasets and the Topic labeling add-on. An organization owner can enable them in billing or license settings.",
        params.instance
      ),
    } as const;
  }
  return result;
}
