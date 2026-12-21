import { z } from "zod";
import {
  zCreateDistributionRequest,
  zCreateSurveyDistributionV3Path,
  zGetSurveyDistributionV3Path,
  zPatchDistributionRequest,
} from "@formbricks/api-v3-schemas";
import { refineNoNullBytes } from "@/app/api/v3/lib/schemas";

/**
 * The request schemas of the v3 distribution routes. The shapes are generated from the contract
 * (`@formbricks/api-v3-schemas`); this module adds only what a generated schema can't carry: closed path
 * parameters, and no NULL bytes anywhere in a write body. Every check that needs the survey or the stored
 * distribution is the distributions module's, and answers 422, 409 or 403.
 */

export const ZV3SurveyDistributionsParams = z.strictObject(zCreateSurveyDistributionV3Path.shape);
export type TV3SurveyDistributionsParams = z.infer<typeof ZV3SurveyDistributionsParams>;

export const ZV3SurveyDistributionParams = z.strictObject(zGetSurveyDistributionV3Path.shape);
export type TV3SurveyDistributionParams = z.infer<typeof ZV3SurveyDistributionParams>;

export const ZV3CreateDistributionBody = zCreateDistributionRequest.superRefine(refineNoNullBytes);
export type TV3CreateDistributionBody = z.infer<typeof ZV3CreateDistributionBody>;

export const ZV3PatchDistributionBody = zPatchDistributionRequest.superRefine(refineNoNullBytes);
export type TV3PatchDistributionBody = z.infer<typeof ZV3PatchDistributionBody>;
