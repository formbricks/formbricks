import { z } from "zod";
import {
  zCreateSurveyInvitesRequest,
  zPatchSurveyInviteRequest,
  zSurveyInviteStatus,
} from "@formbricks/api-v3-schemas";
import { ZId } from "@formbricks/types/common";
import { lengthBoundedArray } from "@/app/api/v3/lib/bounded-array";
import { refineNoNullBytes } from "@/app/api/v3/lib/schemas";
import {
  SURVEY_INVITES_EXTERNAL_REFERENCE_FILTER_MAX,
  SURVEY_INVITES_MAX_ROWS_PER_MCP_CREATE,
  SURVEY_INVITES_MCP_LIST_DEFAULT_LIMIT,
  SURVEY_INVITES_MCP_LIST_MAX_LIMIT,
} from "@/modules/survey-invites/lib/limits";
import { confirmArgument, confirmArgumentFor } from "./confirm-argument";

/**
 * Input schemas for the survey invite tools. Every object is strict, so an argument a tool does not
 * declare is refused rather than dropped. The bodies extend the generated v3 request schemas instead of
 * restating them (the list has no body to extend: REST reads it from the query string). The list's arrays
 * are bounded at input; every other limit (rows, references, Embedded Data size) is the operation's, which
 * answers 422 naming it, as over REST.
 */

const surveyId = ZId.describe("Survey the invites belong to.");
const inviteId = ZId.describe("Survey invite to act on.");

export const ZMcpListSurveyInvitesInput = z
  .object({
    surveyId,
    status: lengthBoundedArray(zSurveyInviteStatus, {
      min: 1,
      max: zSurveyInviteStatus.options.length,
      description: "Only invites in these statuses.",
    }).optional(),
    externalReference: lengthBoundedArray(z.string().min(1), {
      min: 1,
      max: SURVEY_INVITES_EXTERNAL_REFERENCE_FILTER_MAX,
      description: `Only invites with these exact external references (at most ${SURVEY_INVITES_EXTERNAL_REFERENCE_FILTER_MAX}).`,
    }).optional(),
    distributionId: ZId.optional().describe("Only the invites of this Link distribution."),
    contactId: ZId.optional().describe("Only the invites of this contact."),
    workflowId: ZId.optional().describe("Only the invites this workflow made."),
    createdAtGte: z.iso
      .datetime({ offset: true })
      .optional()
      .describe("Only invites created at or after this time."),
    createdAtLte: z.iso
      .datetime({ offset: true })
      .optional()
      .describe("Only invites created at or before this time."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(SURVEY_INVITES_MCP_LIST_MAX_LIMIT)
      .default(SURVEY_INVITES_MCP_LIST_DEFAULT_LIMIT)
      .describe(`Invites per page. Defaults to ${SURVEY_INVITES_MCP_LIST_DEFAULT_LIMIT}.`),
    cursor: z
      .string()
      .min(1)
      .optional()
      .describe("Opaque cursor from a previous list_survey_invites result."),
    includeTotalCount: z
      .boolean()
      .default(false)
      .describe("Include the number of matching invites in meta.totalCount: how many, without paging."),
    sortBy: z.enum(["-createdAt", "createdAt"]).default("-createdAt").describe("Newest first by default."),
  })
  .strict();
export type TMcpListSurveyInvitesInput = z.infer<typeof ZMcpListSurveyInvitesInput>;

export const ZMcpGetSurveyInviteInput = z.object({ surveyId, inviteId }).strict();
export type TMcpGetSurveyInviteInput = z.infer<typeof ZMcpGetSurveyInviteInput>;

export const ZMcpCreateSurveyInvitesInput = zCreateSurveyInvitesRequest
  .extend({
    surveyId,
    invites: zCreateSurveyInvitesRequest.shape.invites.describe(
      `The invites to make, at most ${SURVEY_INVITES_MAX_ROWS_PER_MCP_CREATE}, all on the Link distributionId names (a draft, active or paused Link of the survey). Each row may carry externalReference (the caller's ID for the occasion: the same one returns the existing invite unchanged), embeddedData (keyed by the survey's field names), contact (exactly one of id, email or userId) and expiresAt. All or nothing: one bad row makes none.`
    ),
  })
  .strict()
  .superRefine(refineNoNullBytes);
export type TMcpCreateSurveyInvitesInput = z.infer<typeof ZMcpCreateSurveyInvitesInput>;

export const ZMcpUpdateSurveyInviteInput = zPatchSurveyInviteRequest
  .extend({
    surveyId,
    inviteId,
    embeddedData: zPatchSurveyInviteRequest.shape.embeddedData.describe(
      "Merged into the stored values: a named field is set, null removes it. Only while the invite was never opened."
    ),
    expiresAt: zPatchSurveyInviteRequest.shape.expiresAt.describe(
      "The new expiry, later than now, or null to remove it. Only until the invite is completed or revoked."
    ),
  })
  .strict()
  .superRefine(refineNoNullBytes);
export type TMcpUpdateSurveyInviteInput = z.infer<typeof ZMcpUpdateSurveyInviteInput>;

export const ZMcpRevokeSurveyInviteInput = z
  .object({ surveyId, inviteId, confirm: confirmArgumentFor("revoking this invite") })
  .strict();
export type TMcpRevokeSurveyInviteInput = z.infer<typeof ZMcpRevokeSurveyInviteInput>;

export const ZMcpDeleteSurveyInviteInput = z
  .object({ surveyId, inviteId, confirm: confirmArgument })
  .strict();
export type TMcpDeleteSurveyInviteInput = z.infer<typeof ZMcpDeleteSurveyInviteInput>;
