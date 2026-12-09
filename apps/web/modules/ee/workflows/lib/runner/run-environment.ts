import "server-only";
import type { TResolvedEmailStyle } from "@formbricks/email";
import type { TResponse, TResponseWithQuotas } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  type TWorkflowExecutableDefinition,
  type TWorkflowRunContext,
  type TWorkflowStoredSecret,
  type TWorkflowTriggerRunPayload,
  collectWorkflowSecretIds,
  isLiteralEmailRecipient,
} from "@formbricks/workflows";
import { WEBAPP_URL } from "@/lib/constants";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { getResponse } from "@/lib/response/service";
import { getSurvey } from "@/lib/survey/service";
import { isSurveyOutboundAllowed } from "@/lib/survey/visibility/outbound";
import { getWorkspaceMemberEmails } from "@/lib/workspace/service";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import { loadWorkflowSecretValues } from "@/modules/ee/workflows/lib/secret-headers/workflow-secret-store";
import { resolveEmailActorUserId } from "@/modules/email/lib/email-actor";
import { recordSurveyOutboundSkipped } from "@/modules/response-pipeline/lib/outbound-visibility-metrics";
import { buildWorkflowResponseRunData } from "../response-variables";
import { loadSendEmailStyles } from "./send-email-styles";

/** Thrown when the run cannot be executed at all (definition, survey or response unusable). Fails the run. */
export class WorkflowRunNotExecutableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowRunNotExecutableError";
  }
}

/** The survey response a Response completed run was started by, with the survey it belongs to. */
export interface WorkflowRunSurveyResponse {
  survey: TSurvey;
  /** With the survey invite it came from, which a run reads as `response.inviteId` (ADR 0089). */
  response: TResponse & Pick<TResponseWithQuotas, "inviteId">;
}

/** What a run's steps run against, loaded once per run before the first step. */
export interface WorkflowRunEnvironment {
  runId: string;
  workflowId: string;
  workspaceId: string;
  /** The workflow's creator, recorded on outgoing email audits. */
  configuredByUserId?: string;
  /** Only for Response completed runs; a run started any other way has none. */
  surveyResponse: WorkflowRunSurveyResponse | null;
  /** Only for Webhook runs: the JSON object the Webhook Secret URL call delivered (ENG-7177). */
  payload?: Record<string, unknown>;
  /** Only for Schedule runs: the firing's scheduled time and date (ADR 0086), never the clock's. */
  schedule?: { scheduledAt: string; date: string };
  /**
   * The email style each Send email step sends in, by step id (ADR 0096): its brand kit, or the Workspace
   * default kit when that kit is gone. Loaded only when the run has a Send email step.
   */
  emailStyles: ReadonlyMap<string, TResolvedEmailStyle>;
  /**
   * Lowercased emails of everyone who can access this run's workspace. A literal `to` recipient must
   * be in this set (ENG-2029, ENG-2186). Loaded only when a step has a literal recipient; empty
   * otherwise, which fails closed.
   */
  allowedRecipientEmails: Set<string>;
  /**
   * Plaintext secret header values by secret id, each with the origin it was set for and is only sent
   * to (ENG-7179, ADR 0051), for this run's HTTP request steps. Loaded only when a step has a secret
   * header; scoped to this workflow, so another workflow's id resolves to nothing.
   */
  secretValues: ReadonlyMap<string, TWorkflowStoredSecret>;
  /** The organization and workflow owner the run's emails are rate-limited by (ENG-3823). */
  rateLimit: { organizationId?: string; actorUserId: string | null };
  /** Where survey links point: `<public domain>/s/<surveyId>`. */
  publicDomain: string;
  /** The app's configured address, which `response.responseLink` opens a response on (ADR 0089). */
  webappUrl: string;
  /**
   * The organization has the contacts licence, so a Response completed run reads `response.contactId`
   * (ADR 0076). Only loaded for runs with a response; false otherwise.
   */
  isContactsEnabled: boolean;
}

/**
 * Loads the survey and response of a Response completed run, with the tenant checks: the ids come
 * from the stored (untrusted) trigger payload, so they must belong to this run's workspace and survey.
 */
const loadSurveyResponse = async (
  trigger: Extract<TWorkflowTriggerRunPayload, { type: "response.completed" }>,
  workspaceId: string
): Promise<WorkflowRunSurveyResponse> => {
  const [response, survey] = await Promise.all([
    // A run reads the survey invite the response came from as `response.inviteId` (ADR 0089).
    getResponse(trigger.responseId, { withInviteId: true }),
    getSurvey(trigger.surveyId),
  ]);

  if (!response) {
    throw new WorkflowRunNotExecutableError(`Response ${trigger.responseId} not found`);
  }
  if (!survey) {
    throw new WorkflowRunNotExecutableError(`Survey ${trigger.surveyId} not found`);
  }
  if (survey.workspaceId !== workspaceId) {
    throw new WorkflowRunNotExecutableError(
      `Survey ${trigger.surveyId} does not belong to workspace ${workspaceId}`
    );
  }
  if (response.surveyId !== trigger.surveyId) {
    throw new WorkflowRunNotExecutableError(
      `Response ${trigger.responseId} does not belong to survey ${trigger.surveyId}`
    );
  }

  // ENG-3283: the survey may have been restricted after this run was enqueued. A run forwards the
  // response out of the app, so it stops here rather than sending a restricted survey's data.
  if (!isSurveyOutboundAllowed(survey)) {
    recordSurveyOutboundSkipped("workflow");
    throw new WorkflowRunNotExecutableError(
      `Survey ${trigger.surveyId} is not visible to the whole workspace`
    );
  }

  return { survey, response };
};

/** The survey response a run reads, by trigger: only Response completed runs have one (ENG-7165). */
const loadTriggerSurveyResponse = (
  trigger: TWorkflowTriggerRunPayload,
  workspaceId: string
): Promise<WorkflowRunSurveyResponse | null> => {
  if (trigger.type === "response.completed") return loadSurveyResponse(trigger, workspaceId);
  return Promise.resolve(null);
};

const hasLiteralEmailRecipient = (definition: TWorkflowExecutableDefinition): boolean =>
  definition.nodes.some(
    (node) =>
      node.type === "action" && node.actionType === "send_email" && isLiteralEmailRecipient(node.config.to)
  );

/**
 * Loads everything a run's steps need, independent loads together (ADR 0047): the survey response
 * (Response completed only), the organization, then the member allowlist and the rate-limit actor.
 * The member query runs only when a step has a literal recipient, scoped to the workspace like the
 * enable-time gate.
 */
export const loadWorkflowRunEnvironment = async ({
  runId,
  workflowId,
  workspaceId,
  trigger,
  definition,
  actorUserId,
}: {
  runId: string;
  workflowId: string;
  workspaceId: string;
  trigger: TWorkflowTriggerRunPayload;
  definition: TWorkflowExecutableDefinition;
  actorUserId: string | null;
}): Promise<WorkflowRunEnvironment> => {
  const [surveyResponse, organization, secretValues] = await Promise.all([
    loadTriggerSurveyResponse(trigger, workspaceId),
    getOrganizationByWorkspaceId(workspaceId),
    loadWorkflowSecretValues({ workflowId, workspaceId, secretIds: collectWorkflowSecretIds(definition) }),
  ]);

  const [allowedRecipientEmails, rateLimitActorUserId, isContactsEnabled, emailStyles] = await Promise.all([
    hasLiteralEmailRecipient(definition) ? getWorkspaceMemberEmails(workspaceId) : new Set<string>(),
    organization ? resolveEmailActorUserId(actorUserId, organization.id) : actorUserId,
    surveyResponse && organization ? getIsContactsEnabled(organization.id) : false,
    loadSendEmailStyles({ workflowId, workspaceId, organizationId: organization?.id, definition }),
  ]);

  return {
    runId,
    workflowId,
    workspaceId,
    configuredByUserId: actorUserId ?? undefined,
    surveyResponse,
    ...(trigger.type === "webhook" ? { payload: trigger.payload } : {}),
    ...(trigger.type === "schedule"
      ? { schedule: { scheduledAt: trigger.scheduledAt, date: trigger.date } }
      : {}),
    emailStyles,
    allowedRecipientEmails,
    secretValues,
    rateLimit: { organizationId: organization?.id, actorUserId: rateLimitActorUserId },
    publicDomain: getPublicDomain(),
    webappUrl: WEBAPP_URL,
    isContactsEnabled,
  };
};

/**
 * The run context a run starts with (ADR 0045): the response's `response.<id>` Variables
 * (buildWorkflowResponseRunData); a Webhook run's payload for `payload.<path>` (ENG-7177); a Schedule
 * run's `schedule.scheduledAt` and `schedule.date` (ADR 0086); and no step outputs yet.
 */
export const createInitialRunContext = (environment: WorkflowRunEnvironment): TWorkflowRunContext => {
  const surveyResponse = environment.surveyResponse;
  return {
    steps: {},
    ...(surveyResponse
      ? {
          response: buildWorkflowResponseRunData({
            ...surveyResponse,
            workspaceId: environment.workspaceId,
            webappUrl: environment.webappUrl,
            isContactsEnabled: environment.isContactsEnabled,
          }),
        }
      : {}),
    ...(environment.payload ? { payload: environment.payload } : {}),
    ...(environment.schedule ? { schedule: environment.schedule } : {}),
  };
};
