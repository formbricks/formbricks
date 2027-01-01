import { z } from "zod";
import {
  zCreateDistributionRequest,
  zDistributionStatus,
  zDistributionType,
  zPatchDistributionRequest,
} from "@formbricks/api-v3-schemas";
import { ZId } from "@formbricks/types/common";
import { lengthBoundedArray } from "@/app/api/v3/lib/bounded-array";
import { refineNoNullBytes } from "@/app/api/v3/lib/schemas";
import {
  DISTRIBUTIONS_MCP_LIST_DEFAULT_LIMIT,
  DISTRIBUTIONS_MCP_LIST_MAX_LIMIT,
} from "@/modules/distributions/lib/limits";
import { confirmArgument } from "./confirm-argument";

/**
 * Input schemas for the distribution tools. Every object is strict, so an argument a tool does not
 * declare is refused rather than dropped. The bodies extend the generated v3 request schemas instead of
 * restating them (the list has no body to extend: REST reads it from the query string). Every check that
 * needs the survey is the operation's, which answers 422, 409 or 403, as over REST.
 */

const surveyId = ZId.describe("Link survey the distributions belong to.");
const distributionId = ZId.describe("Distribution to act on.");

const settingDescriptions = {
  access:
    "Who may answer through the distribution's own link: anyone, or invite_only (a link distribution only).",
  pin: "A four-digit PIN the link asks for, or null for none. Never returned: reads say hasPin.",
  isVerifyEmailEnabled: "Ask for an email address and send a verification link before the survey.",
  recaptcha: "reCAPTCHA spam protection on the link, or null. Turning it on needs spam protection.",
  finishLater:
    "Whether respondents can leave and continue in the same browser, and how long after their last answer: browserClose (24 hours at the latest), 24h, 1w or 1m. Null is off; a new distribution starts on with 1w. Invites can always be continued.",
  shareCard:
    "The link preview: title and description keyed by the survey's language codes (the default language required), and an ogImage URL. Replaces the stored card as a whole.",
  slug: "A pretty URL for a link distribution, unique on the instance. Self-hosted instances only.",
};

export const ZMcpListSurveyDistributionsInput = z
  .object({
    surveyId,
    status: lengthBoundedArray(zDistributionStatus, {
      min: 1,
      max: zDistributionStatus.options.length,
      description: "Only distributions in these statuses. Archived ones are listed unless left out here.",
    }).optional(),
    type: lengthBoundedArray(zDistributionType, {
      min: 1,
      max: zDistributionType.options.length,
      description: "Only distributions of these types.",
    }).optional(),
    limit: z
      .number()
      .int()
      .min(1)
      .max(DISTRIBUTIONS_MCP_LIST_MAX_LIMIT)
      .default(DISTRIBUTIONS_MCP_LIST_DEFAULT_LIMIT)
      .describe(`Distributions per page. Defaults to ${DISTRIBUTIONS_MCP_LIST_DEFAULT_LIMIT}.`),
    cursor: z
      .string()
      .min(1)
      .optional()
      .describe("Opaque cursor from a previous list_survey_distributions result."),
    includeTotalCount: z
      .boolean()
      .default(false)
      .describe("Include the number of matching distributions in meta.totalCount."),
    sortBy: z
      .enum(["createdAt", "-createdAt"])
      .default("createdAt")
      .describe("Oldest first by default, so the Survey link comes first."),
  })
  .strict();
export type TMcpListSurveyDistributionsInput = z.infer<typeof ZMcpListSurveyDistributionsInput>;

export const ZMcpGetSurveyDistributionInput = z.object({ surveyId, distributionId }).strict();
export type TMcpGetSurveyDistributionInput = z.infer<typeof ZMcpGetSurveyDistributionInput>;

export const ZMcpCreateSurveyDistributionInput = zCreateDistributionRequest
  .extend({
    surveyId,
    name: zCreateDistributionRequest.shape.name.describe("Shown in the app's list. Not blank."),
    type: zCreateDistributionRequest.shape.type.describe(
      "link, qr_code, social_post, website_embed or email_embed. Can't change later; only a link holds invites."
    ),
    access: zCreateDistributionRequest.shape.access.describe(settingDescriptions.access),
    pin: zCreateDistributionRequest.shape.pin.describe(settingDescriptions.pin),
    isVerifyEmailEnabled: zCreateDistributionRequest.shape.isVerifyEmailEnabled.describe(
      settingDescriptions.isVerifyEmailEnabled
    ),
    recaptcha: zCreateDistributionRequest.shape.recaptcha.describe(settingDescriptions.recaptcha),
    finishLater: zCreateDistributionRequest.shape.finishLater.describe(settingDescriptions.finishLater),
    shareCard: zCreateDistributionRequest.shape.shareCard.describe(settingDescriptions.shareCard),
    slug: zCreateDistributionRequest.shape.slug.describe(settingDescriptions.slug),
  })
  .strict()
  .superRefine(refineNoNullBytes);
export type TMcpCreateSurveyDistributionInput = z.infer<typeof ZMcpCreateSurveyDistributionInput>;

export const ZMcpUpdateSurveyDistributionInput = zPatchDistributionRequest
  .extend({
    surveyId,
    distributionId,
    name: zPatchDistributionRequest.shape.name.describe("A new name. Any distribution can be renamed."),
    access: zPatchDistributionRequest.shape.access.describe(settingDescriptions.access),
    pin: zPatchDistributionRequest.shape.pin.describe(settingDescriptions.pin),
    isVerifyEmailEnabled: zPatchDistributionRequest.shape.isVerifyEmailEnabled.describe(
      settingDescriptions.isVerifyEmailEnabled
    ),
    recaptcha: zPatchDistributionRequest.shape.recaptcha.describe(settingDescriptions.recaptcha),
    finishLater: zPatchDistributionRequest.shape.finishLater.describe(settingDescriptions.finishLater),
    shareCard: zPatchDistributionRequest.shape.shareCard.describe(settingDescriptions.shareCard),
    slug: zPatchDistributionRequest.shape.slug.describe(settingDescriptions.slug),
  })
  .strict()
  .superRefine(refineNoNullBytes);
export type TMcpUpdateSurveyDistributionInput = z.infer<typeof ZMcpUpdateSurveyDistributionInput>;

/** Publish, pause, resume, archive and unarchive take the ids only. */
export const ZMcpMoveSurveyDistributionInput = z.object({ surveyId, distributionId }).strict();
export type TMcpMoveSurveyDistributionInput = z.infer<typeof ZMcpMoveSurveyDistributionInput>;

export const ZMcpDeleteSurveyDistributionInput = z
  .object({ surveyId, distributionId, confirm: confirmArgument })
  .strict();
export type TMcpDeleteSurveyDistributionInput = z.infer<typeof ZMcpDeleteSurveyDistributionInput>;
