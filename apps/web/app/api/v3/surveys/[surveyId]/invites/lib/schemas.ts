import { z } from "zod";
import {
  zCreateSurveyInvitesRequest,
  zCreateSurveyInvitesV3Path,
  zGetSurveyInviteV3Path,
  zPatchSurveyInviteRequest,
} from "@formbricks/api-v3-schemas";
import { refineNoNullBytes } from "@/app/api/v3/lib/schemas";

/**
 * The request schemas of the v3 survey invite routes. The shapes are generated from the contract
 * (`@formbricks/api-v3-schemas`); this module adds only what a generated schema can't carry: closed path
 * parameters, and no NULL bytes anywhere in a write body. Every limit and every check that needs the
 * survey or the stored invite (row count, external reference, Embedded Data, expiry, contact) is the
 * survey invites module's, and answers 422.
 */

export const ZV3SurveyInvitesParams = z.strictObject(zCreateSurveyInvitesV3Path.shape);
export type TV3SurveyInvitesParams = z.infer<typeof ZV3SurveyInvitesParams>;

export const ZV3SurveyInviteParams = z.strictObject(zGetSurveyInviteV3Path.shape);
export type TV3SurveyInviteParams = z.infer<typeof ZV3SurveyInviteParams>;

export const ZV3CreateSurveyInvitesBody = zCreateSurveyInvitesRequest.superRefine(refineNoNullBytes);
export type TV3CreateSurveyInvitesBody = z.infer<typeof ZV3CreateSurveyInvitesBody>;

export const ZV3PatchSurveyInviteBody = zPatchSurveyInviteRequest.superRefine(refineNoNullBytes);
export type TV3PatchSurveyInviteBody = z.infer<typeof ZV3PatchSurveyInviteBody>;
