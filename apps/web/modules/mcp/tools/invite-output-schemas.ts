import { z } from "zod";
import { zCountedListMeta, zCreatedSurveyInvite, zSurveyInvite } from "@formbricks/api-v3-schemas";
import { mcpToolOutput } from "./output-schemas";

/**
 * What the survey invite tools answer with, built from the generated v3 schemas and never retyped. Their
 * own file, apart from `invite-schemas.ts`, because that one is held to "no open object" by
 * `schemas.test.ts` and the shared error envelope's `invalid_params` items are deliberately loose.
 */

export const ZMcpSurveyInviteOutput = mcpToolOutput(zSurveyInvite);

export const ZMcpCreatedSurveyInvitesOutput = mcpToolOutput(z.array(zCreatedSurveyInvite));

// The invite list's `meta` carries an exact total and no `totalCountRelation`, so the shared envelope's
// `meta` is replaced rather than satisfied.
export const ZMcpSurveyInviteListOutput = mcpToolOutput(z.array(zSurveyInvite)).extend({
  meta: zCountedListMeta.optional(),
});

/** A delete answers 204: no `data`, just the request id. */
export { ZMcpAcknowledgement as ZMcpSurveyInviteDeleteOutput } from "./output-schemas";
