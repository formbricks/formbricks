import "server-only";
import { resolveWorkspaceFeedbackTenant } from "@/app/api/v3/feedbackRecords/lib/access";
import { problemForbidden } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { getIsTopicLabelingEnabled } from "@/modules/ee/unify-feedback/topics-subtopics/lib/entitlement";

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
