import { z } from "zod";
import { zGetSurveyPreviewLinkV3Path, zUpdateSurveyPreviewLinkRequest } from "@formbricks/api-v3-schemas";

/**
 * The request schemas of the v3 preview link routes, generated from the contract
 * (`@formbricks/api-v3-schemas`). Only the closed path parameters are added: OpenAPI can't state them.
 */
export const ZV3SurveyPreviewLinkParams = z.strictObject(zGetSurveyPreviewLinkV3Path.shape);

export const ZV3UpdateSurveyPreviewLinkBody = zUpdateSurveyPreviewLinkRequest;
export type TV3UpdateSurveyPreviewLinkBody = z.infer<typeof ZV3UpdateSurveyPreviewLinkBody>;
