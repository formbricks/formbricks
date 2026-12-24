import "server-only";
import { prisma } from "@formbricks/database";
import { type JobHandler, type TWorkflowHttpRequestDeliveryJobData, putJobBackLater } from "@formbricks/jobs";
import { logger } from "@formbricks/logger";
import {
  type TWorkflowHttpRequestActionNode,
  type TWorkflowStoredSecret,
  WORKFLOW_HTTP_RUN_LIMITS,
  WORKFLOW_SECRET_MASK,
  ZWorkflowHttpRequestActionNode,
  resolveBoundWorkflowSecret,
} from "@formbricks/workflows";
import { env } from "@/lib/env";
import { getSurveyInviteTokens } from "@/modules/survey-invites/lib/service";
import {
  type TWorkflowHttpRequestRecord,
  capRequestRecord,
  collectSentSecretValues,
  isWorkflowHttpErrorStatus,
  summarizeWorkflowHttpResponse,
} from "../http-request/request";
import {
  type WorkflowHttpCall,
  type WorkflowHttpCallResult,
  sendWorkflowHttpRequest,
} from "../http-request/send-http-request";
import { loadWorkflowSecretValues } from "../secret-headers/workflow-secret-store";
import { putBackInviteTokens } from "./invite-links";
import { toJsonRecord } from "./json-record";
import { admitHttpRequestDelivery } from "./run-admission";
import { WORKFLOW_HTTP_REQUEST_WAITED_TOO_LONG_ERROR } from "./run-errors";
import { recordWorkflowRunCapWait } from "./run-metrics";

const isRequestRecord = (value: unknown): value is TWorkflowHttpRequestRecord => {
  const record = toJsonRecord(value);
  return typeof record.method === "string" && typeof record.url === "string" && Array.isArray(record.headers);
};

/** The step's node in the definition the run executed (its version, else the live one). */
const findHttpRequestNode = (definition: unknown, stepId: string): TWorkflowHttpRequestActionNode | null => {
  const nodes = toJsonRecord(definition).nodes;
  if (!Array.isArray(nodes)) return null;
  const parsed = ZWorkflowHttpRequestActionNode.safeParse(
    nodes.find((node) => toJsonRecord(node).id === stepId)
  );
  return parsed.success ? parsed.data : null;
};

/**
 * Rebuilds the call from the stored (masked) request: each masked header of a secret takes its value
 * from the workflow's secret row as it is now, so a Replace done in between is already used (ADR 0043),
 * and only while that value is still set for the request's origin (ADR 0051).
 */
const rebuildCall = (
  request: TWorkflowHttpRequestRecord,
  node: TWorkflowHttpRequestActionNode,
  secretValues: ReadonlyMap<string, TWorkflowStoredSecret>
): { call: WorkflowHttpCall } | { error: string } => {
  const secretIdsByName = new Map(
    node.config.headers
      .filter((header) => header.secret === true)
      .map((header) => [header.name.toLowerCase(), header.secretId])
  );
  const headers: Record<string, string> = {};
  for (const header of request.headers) {
    const isSecret = secretIdsByName.has(header.name.toLowerCase()) && header.value === WORKFLOW_SECRET_MASK;
    if (!isSecret) {
      headers[header.name] = header.value;
      continue;
    }
    const secretId = secretIdsByName.get(header.name.toLowerCase());
    const resolved = resolveBoundWorkflowSecret({
      headerName: header.name,
      secret: secretId ? secretValues.get(secretId) : undefined,
      requestUrl: request.url,
      savedUrl: node.config.url,
    });
    if (resolved === undefined) return { error: `Secret header ${header.name} has no value; enter it again` };
    if ("error" in resolved) return resolved;
    headers[header.name] = resolved.value;
  }
  return {
    call: {
      method: request.method,
      url: request.url,
      headers,
      ...(request.body === undefined ? {} : { body: request.body }),
    },
  };
};

/** A "Don't wait" request whose invite is gone (spec 5.3): it fails for good, unsent. */
export const WORKFLOW_HTTP_REQUEST_INVITE_GONE_ERROR =
  "The invite whose link this request carries no longer exists, so the request was not sent.";

/**
 * The stored request with its masked invite links put back, read from the invites in the order the step
 * masked them (`maskedInviteIds`), and the tokens, so an echo of one in the response is masked again.
 */
const putBackInviteLinks = async (
  request: TWorkflowHttpRequestRecord,
  maskedInviteIds: unknown,
  workspaceId: string
): Promise<{ request: TWorkflowHttpRequestRecord; tokens: string[] } | { error: string }> => {
  const inviteIds = Array.isArray(maskedInviteIds)
    ? maskedInviteIds.filter((id): id is string => typeof id === "string")
    : [];
  if (inviteIds.length === 0) return { request, tokens: [] };
  const tokensById = await getSurveyInviteTokens(workspaceId, inviteIds);
  const tokens = inviteIds.map((id) => tokensById.get(id));
  if (tokens.includes(undefined)) return { error: WORKFLOW_HTTP_REQUEST_INVITE_GONE_ERROR };
  const restored = putBackInviteTokens(request, tokens as string[]);
  if (!restored) return { error: WORKFLOW_HTTP_REQUEST_INVITE_GONE_ERROR };
  return { request: restored, tokens: [...new Set(tokens as string[])] };
};

/** The step's final row: what run detail shows for a "Don't wait" call. The request body is capped now. */
const finalOutput = (
  request: TWorkflowHttpRequestRecord,
  result: WorkflowHttpCallResult | null,
  sentSecretValues: readonly string[]
) => {
  const delivered = result?.response && !isWorkflowHttpErrorStatus(result.response.status);
  return {
    mode: "dont_wait",
    delivery: delivered ? "sent" : "failed",
    request: capRequestRecord(request),
    ...(result?.response ? summarizeWorkflowHttpResponse(result.response, sentSecretValues).record : {}),
    ...(result ? { attempts: result.attempts } : {}),
  };
};

const failureMessage = (result: WorkflowHttpCallResult): string | null => {
  if (!result.response) return result.error ?? "The request could not be sent";
  if (isWorkflowHttpErrorStatus(result.response.status)) {
    return `The HTTP request was answered with status ${result.response.status.toString()}`;
  }
  return null;
};

/**
 * Handler for `workflow-http-request.deliver`: one HTTP request step set to "Don't wait" (ENG-7179,
 * ADR 0047). The run has already moved on; this job sends the request its step stored, with the same
 * checks and 3 retries as a waiting step, and records the outcome on the step's log row only. A
 * failure shows on the step and never fails the run.
 *
 * At most once: the job claims the row before it sends, by stamping `deliveryStartedAt` on a row still
 * `running` with `delivery: "sending"` and no stamp, in one guarded write, and sends only when that
 * write took the row. A redelivered job (a stalled worker's job run again, or a duplicate) finds the
 * stamp and leaves the row alone: the call may already have gone out, so it is never sent again. If
 * the claiming worker died mid-send, the row stays `sending` and the repair job marks it failed 10
 * minutes after the stamp ("may or may not have reached its target"), which beats sending it twice.
 * The final write is guarded on `running`, so a row the repair job already failed keeps that outcome.
 * Tenant-scoped by the job's workspace.
 *
 * The stamp is the request's slot under its organization's cap (ADR 0087): over the cap the row stays
 * sending and the job goes back without using its attempt; after 24 hours of waiting it fails unsent.
 * Each try waits `WORKFLOW_HTTP_REQUEST_TIMEOUT_MS`; on a stopping server the try in flight finishes
 * and no further try is made (ADR 0088).
 */
export const createWorkflowHttpRequestDeliveryJobHandler =
  ({
    send = (call, { isStopping }) =>
      sendWorkflowHttpRequest(call, {
        retries: WORKFLOW_HTTP_RUN_LIMITS.retries,
        timeoutMs: env.WORKFLOW_HTTP_REQUEST_TIMEOUT_MS,
        isStopping,
      }),
    organizationConcurrency = () => env.WORKFLOW_RUN_ORG_CONCURRENCY,
    now = () => new Date(),
  }: {
    send?: (
      call: WorkflowHttpCall,
      options: { isStopping: () => boolean }
    ) => Promise<WorkflowHttpCallResult>;
    organizationConcurrency?: () => number;
    now?: () => Date;
  } = {}): JobHandler<TWorkflowHttpRequestDeliveryJobData> =>
  async (data, context) => {
    const logContext = {
      jobId: context.jobId,
      workflowRunId: data.workflowRunId,
      workflowId: data.workflowId,
      workspaceId: data.workspaceId,
      stepId: data.stepId,
    };

    const run = await prisma.workflowRun.findFirst({
      where: { id: data.workflowRunId, workspaceId: data.workspaceId },
      select: {
        workflowId: true,
        workflowVersion: { select: { definition: true } },
        workflow: { select: { definition: true } },
      },
    });
    if (!run) {
      logger.error(logContext, "Workflow run for HTTP request delivery not found; dropping job");
      return undefined;
    }

    const row = await prisma.workflowRunLog.findFirst({
      where: { runId: data.workflowRunId, stepId: data.stepId },
      select: { status: true, output: true, startedAt: true },
    });
    const output = toJsonRecord(row?.output);
    if (row?.status !== "running" || output.delivery !== "sending" || !isRequestRecord(output.request)) {
      logger.info(logContext, "Workflow HTTP request is no longer sending; skipping delivery");
      return undefined;
    }
    if (output.deliveryStartedAt !== undefined) {
      logger.warn(logContext, "Workflow HTTP request was already picked up by its job; not sending it again");
      return undefined;
    }
    const request = output.request;

    const finish = async (
      status: "succeeded" | "failed",
      error: string | null,
      result: WorkflowHttpCallResult | null,
      sentSecretValues: readonly string[] = []
    ) => {
      const written = await prisma.workflowRunLog.updateMany({
        where: { runId: data.workflowRunId, stepId: data.stepId, status: "running" },
        data: {
          status,
          error,
          output: finalOutput(request, result, sentSecretValues),
          finishedAt: new Date(),
        },
      });
      if (written.count === 0) logger.info(logContext, "Workflow HTTP request step was finalized elsewhere");
    };

    const node = findHttpRequestNode(run.workflowVersion?.definition ?? run.workflow.definition, data.stepId);
    if (!node) {
      await finish("failed", "The HTTP request step no longer exists", null);
      return undefined;
    }
    const secretIds = node.config.headers.flatMap((header) =>
      header.secret === true && header.secretId ? [header.secretId] : []
    );
    const secretValues = await loadWorkflowSecretValues({
      workflowId: run.workflowId,
      workspaceId: data.workspaceId,
      secretIds,
    });
    // Invite links in the request were saved masked (ADR 0081): each goes back from its invite as it is now.
    const links = await putBackInviteLinks(request, output.maskedInviteIds, data.workspaceId);
    if ("error" in links) {
      await finish("failed", links.error, null);
      return undefined;
    }
    const rebuilt = rebuildCall(links.request, node, secretValues);
    if ("error" in rebuilt) {
      await finish("failed", rebuilt.error, null);
      return undefined;
    }

    // The claim and the slot: only one delivery of this job can take a row without a stamp, and only
    // while its organization is under the cap. The stamp stays until the final write replaces the output.
    const admission = await admitHttpRequestDelivery({
      runId: data.workflowRunId,
      stepId: data.stepId,
      workspaceId: data.workspaceId,
      output,
      startedAt: row.startedAt,
      now: now(),
      organizationConcurrency: organizationConcurrency(),
    });
    if (admission.kind === "wait") {
      recordWorkflowRunCapWait("http_request");
      return putJobBackLater(admission.delayMs);
    }
    if (admission.kind === "waited_too_long") {
      await finish("failed", WORKFLOW_HTTP_REQUEST_WAITED_TOO_LONG_ERROR, null);
      return undefined;
    }
    if (admission.kind === "not_claimable") {
      logger.warn(logContext, "Workflow HTTP request was already picked up by its job; not sending it again");
      return undefined;
    }

    const result = await send(rebuilt.call, { isStopping: context.isStopping ?? (() => false) });
    const error = failureMessage(result);
    // A response that echoes a secret or an invite link is kept masked.
    await finish(error ? "failed" : "succeeded", error, result, [
      ...collectSentSecretValues(rebuilt.call, request),
      ...links.tokens,
    ]);
    if (error)
      logger.warn({ ...logContext, attempts: result.attempts }, "Workflow HTTP request delivery failed");
    return undefined;
  };

export const processWorkflowHttpRequestDeliveryJob = createWorkflowHttpRequestDeliveryJobHandler();
