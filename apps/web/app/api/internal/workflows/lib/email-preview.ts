import "server-only";
import { z } from "zod";
import { type TWorkflowIdInput, ZWorkflowSendEmailActionConfig } from "@formbricks/workflows";
import { loadAndAuthorize, toProblemResponse } from "@formbricks/workflows/server";
import { successResponse } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { buildWorkflowApiContext, workflowsService } from "@/app/api/v3/workflows/lib/context";
import { DEFAULT_LOCALE } from "@/lib/constants";
import { renderWorkflowEmailPreview } from "@/modules/ee/workflows/lib/email-preview";
import { getUserLocale } from "@/modules/survey/editor/lib/user";

// A body names each Variable once; far above what a person writes, low enough to bound the lookups.
const MAX_PREVIEW_LABELS = 500;
const MAX_PREVIEW_LABEL_LENGTH = 200;
const MAX_PREVIEW_TOKEN_ID_LENGTH = 512;

const { subject, body, brandKitId } = ZWorkflowSendEmailActionConfig.shape;

/**
 * What the step's Preview sends (ENG-7915): its unsaved subject, body and kit, held to the step's own limits,
 * and the editor's names for the Variables in them, which only become placeholder text.
 */
export const ZWorkflowEmailPreviewInput = z.strictObject({
  subject,
  body,
  brandKitId,
  labels: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(MAX_PREVIEW_TOKEN_ID_LENGTH),
        label: z.string().max(MAX_PREVIEW_LABEL_LENGTH),
      })
    )
    .max(MAX_PREVIEW_LABELS)
    .default([]),
});
export type TWorkflowEmailPreviewInput = z.infer<typeof ZWorkflowEmailPreviewInput>;

/**
 * `POST /api/internal/workflows/{workflowId}/email-preview`: a Send email step's email as it would be sent,
 * in the step's kit, with placeholders instead of a run's data (`renderWorkflowEmailPreview`). Edit rights on
 * the workflow, like saving the step; archived workflows still answer, since nothing is written.
 */
export const renderWorkflowEmailPreviewOperation = async ({
  authentication,
  requestId,
  instance,
  params,
  input,
}: {
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
  params: TWorkflowIdInput;
  input: TWorkflowEmailPreviewInput;
}): Promise<Response> => {
  const ctx = buildWorkflowApiContext(authentication, requestId, instance);
  try {
    const workflow = await loadAndAuthorize(workflowsService, ctx, params.workflowId, "readWrite");
    if (workflow instanceof Response) return workflow;

    const locale = (ctx.userId ? await getUserLocale(ctx.userId) : undefined) ?? DEFAULT_LOCALE;
    const preview = await renderWorkflowEmailPreview({
      workspaceId: workflow.workspaceId,
      brandKitId: input.brandKitId,
      subject: input.subject,
      body: input.body,
      labels: new Map(input.labels.map(({ id, label }) => [id, label])),
      locale,
    });
    return successResponse(preview, { requestId });
  } catch (error) {
    return toProblemResponse(error, ctx);
  }
};
