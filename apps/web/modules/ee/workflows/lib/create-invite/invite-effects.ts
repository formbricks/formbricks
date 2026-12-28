import "server-only";
import { prisma } from "@formbricks/database";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { findNotWorkspaceVisibleSurveyIds } from "@/lib/survey/visibility/outbound";
import {
  type TCreateSurveyInviteRow,
  type TCreateSurveyInvitesResult,
  createSurveyInvites,
  getSurveyInviteByExternalReference,
  getSurveyInviteSurvey,
  planSurveyInvites,
} from "@/modules/survey-invites/lib/service";
import { buildSurveyInviteLink } from "@/modules/survey-invites/lib/token";

/** What a Create invite step asks the invites module for: one row, as its workflow (ADR 0080). */
export interface TWorkflowInviteRequest {
  workspaceId: string;
  organizationId: string;
  workflowId: string;
  surveyId: string;
  /** The Link the invite belongs to; null for a step saved before distributions: the Survey link. */
  distributionId: string | null;
  row: TCreateSurveyInviteRow;
  onContactNotFound: "reject" | "createWithoutContact";
}

/**
 * What came of it. `created` is a real invite with its bare link (in memory only, ADR 0081); `would_create`
 * is a Test run's (ADR 0049): every check ran, nothing was written, and the link is the placeholder.
 */
export type TWorkflowInviteOutcome =
  | { kind: "survey_missing" }
  | { kind: "survey_restricted" }
  | { kind: "refused"; result: Exclude<TCreateSurveyInvitesResult, { ok: true }> }
  | {
      kind: "created";
      inviteId: string;
      created: boolean;
      contactId: string | null;
      /** The contact's `email` attribute, null without a contact or without one. */
      contactEmail: string | null;
      expiresAt: Date | null;
      bareLink: string;
    }
  | {
      kind: "would_create";
      /** The invite the external reference already has, which a real run would return unchanged. */
      existingInviteId: string | null;
      contactId: string | null;
      contactEmail: string | null;
      expiresAt: Date | null;
      bareLink: string;
    };

/** The placeholder link of a Test run (spec 5.3): the wrong shape for a token, so it opens "link invalid". */
export const TEST_RUN_INVITE_TOKEN = "TEST-RUN";

/**
 * The survey the step makes its invite for, scoped to the run's workspace, and whether it may serve a
 * workflow: a survey restricted to some people can't (ENG-3283), as for a trigger's survey.
 */
const loadSurvey = async (request: TWorkflowInviteRequest) => {
  const [survey, restricted] = await Promise.all([
    getSurveyInviteSurvey(request.surveyId, request.workspaceId),
    findNotWorkspaceVisibleSurveyIds([request.surveyId]),
  ]);
  if (!survey) return { kind: "survey_missing" as const };
  if (restricted.length > 0) return { kind: "survey_restricted" as const };
  return { kind: "ok" as const, survey };
};

/**
 * The contact's `email` attribute, for the step's Contact email Variable (so a Schedule run can
 * email the contact it invites). The contact came from the invites operation's lookup in the workspace's
 * own directory, so its id needs no further scoping.
 */
const readContactEmail = async (contactId: string | null): Promise<string | null> => {
  if (!contactId) return null;
  const attribute = await prisma.contactAttribute.findFirst({
    where: { contactId, attributeKey: { key: "email" } },
    select: { value: true },
  });
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty attribute value counts as missing
  return attribute?.value || null;
};

const operationInput = (
  request: TWorkflowInviteRequest,
  survey: NonNullable<Awaited<ReturnType<typeof getSurveyInviteSurvey>>>
) => ({
  survey,
  organizationId: request.organizationId,
  distributionId: request.distributionId,
  rows: [request.row],
  onContactNotFound: request.onContactNotFound,
  source: "workflow" as const,
  workflowId: request.workflowId,
  maxRows: 1,
});

/** A real run: the invites API's create operation with one row. It writes no audit event, and neither does the step. */
export const createWorkflowInvite = async (
  request: TWorkflowInviteRequest
): Promise<TWorkflowInviteOutcome> => {
  const loaded = await loadSurvey(request);
  if (loaded.kind !== "ok") return loaded;
  const result = await createSurveyInvites(operationInput(request, loaded.survey));
  if (!result.ok) return { kind: "refused", result };
  const [{ invite, created }] = result.invites;
  return {
    kind: "created",
    inviteId: invite.id,
    created,
    contactId: invite.contactId,
    contactEmail: await readContactEmail(invite.contactId),
    expiresAt: invite.expiresAt,
    bareLink: buildSurveyInviteLink(invite.tokenEncrypted),
  };
};

/** A Test run: every check of the create operation, the contact looked up for real, nothing written. */
export const checkWorkflowInvite = async (
  request: TWorkflowInviteRequest
): Promise<TWorkflowInviteOutcome> => {
  const loaded = await loadSurvey(request);
  if (loaded.kind !== "ok") return loaded;
  const plan = await planSurveyInvites(operationInput(request, loaded.survey));
  if (!plan.ok) return { kind: "refused", result: plan };
  const [row] = plan.rows;
  const existing = row.externalReference
    ? await getSurveyInviteByExternalReference(loaded.survey.id, row.externalReference)
    : null;
  const contactId = existing ? existing.contactId : row.contactId;
  return {
    kind: "would_create",
    existingInviteId: existing?.id ?? null,
    contactId,
    contactEmail: await readContactEmail(contactId),
    expiresAt: existing ? existing.expiresAt : row.expiresAt,
    bareLink: `${getPublicDomain()}/i/${TEST_RUN_INVITE_TOKEN}`,
  };
};
