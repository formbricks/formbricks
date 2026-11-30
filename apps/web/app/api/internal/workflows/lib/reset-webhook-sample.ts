import "server-only";
import { prisma } from "@formbricks/database";
import {
  type TWorkflowIdInput,
  WORKFLOW_SAMPLE_LAST_CALL_SOURCE,
  WORKFLOW_SAMPLE_TRIGGER_SOURCE,
  WORKFLOW_TRIGGERS,
} from "@formbricks/workflows";
import {
  WorkflowInvalidStateError,
  assertNotArchived,
  loadAndAuthorize,
  toProblemResponse,
} from "@formbricks/workflows/server";
import { noContentResponse } from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { buildWorkflowApiContext, workflowsService } from "@/app/api/v3/workflows/lib/context";

/**
 * `DELETE /api/internal/workflows/{workflowId}/webhook-sample`: Reset payload on the Webhook trigger.
 * Removes the expected payload and the last call, so the trigger waits for a new example request again.
 * The enabled version keeps running as published; enabling the draft again needs a new payload.
 *
 * Write access; archived workflows are read-only; only a Webhook trigger has a payload to reset. Audited
 * as `updated` with which sample changed, never its content (a payload can hold customer data).
 */
export const resetWebhookSample = async ({
  authentication,
  requestId,
  instance,
  auditLog,
  params,
}: {
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
  auditLog?: TV3AuditLog;
  params: TWorkflowIdInput;
}): Promise<Response> => {
  const ctx = buildWorkflowApiContext(authentication, requestId, instance, auditLog);
  try {
    const workflow = await loadAndAuthorize(workflowsService, ctx, params.workflowId, "readWrite");
    if (workflow instanceof Response) return workflow;
    assertNotArchived(workflow);
    if (workflow.definition.trigger?.triggerType !== WORKFLOW_TRIGGERS.WEBHOOK) {
      throw new WorkflowInvalidStateError("This workflow has no Webhook trigger.");
    }

    // The status check rides in the delete itself, so an archive that lands after the load above still
    // keeps its samples: one statement, no separate read to go stale.
    const { count } = await prisma.workflowSample.deleteMany({
      where: {
        workflowId: workflow.id,
        workspaceId: workflow.workspaceId,
        source: { in: [WORKFLOW_SAMPLE_TRIGGER_SOURCE, WORKFLOW_SAMPLE_LAST_CALL_SOURCE] },
        workflow: { status: { not: "archived" } },
      },
    });
    if (count === 0) {
      const current = await prisma.workflow.findUnique({
        where: { id: workflow.id },
        select: { status: true },
      });
      if (current) assertNotArchived(current);
    }

    await ctx.recordAudit?.({
      targetId: workflow.id,
      workspaceId: workflow.workspaceId,
      newObject: { sample: WORKFLOW_SAMPLE_TRIGGER_SOURCE, reset: true },
    });

    return noContentResponse({ requestId });
  } catch (error) {
    return toProblemResponse(error, ctx);
  }
};
