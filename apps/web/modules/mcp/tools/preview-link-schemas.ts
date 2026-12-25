import { z } from "zod";
import { zUpdateSurveyPreviewLinkRequest } from "@formbricks/api-v3-schemas";
import { ZId } from "@formbricks/types/common";
import { confirmArgumentFor } from "./confirm-argument";

/**
 * Input schemas for the preview link tools. Strict, so an argument a tool does not declare is refused
 * rather than dropped; the body extends the generated v3 request schema instead of restating it.
 */

const confirmTurnOn = confirmArgumentFor("turning on this survey's preview link");

const surveyId = ZId.describe(
  "Survey whose preview link to act on: a link or web/app survey, in any status."
);

export const ZMcpGetSurveyPreviewLinkInput = z.object({ surveyId }).strict();
export type TMcpGetSurveyPreviewLinkInput = z.infer<typeof ZMcpGetSurveyPreviewLinkInput>;

export const ZMcpSetSurveyPreviewLinkInput = zUpdateSurveyPreviewLinkRequest
  .extend({
    surveyId,
    enabled: zUpdateSurveyPreviewLinkRequest.shape.enabled.describe(
      "true turns the link on, false turns it off. Turning it on again brings back the same address."
    ),
    confirm: confirmTurnOn.describe(`${confirmTurnOn.description} Turning it off needs no confirmation.`),
  })
  .strict();
export type TMcpSetSurveyPreviewLinkInput = z.infer<typeof ZMcpSetSurveyPreviewLinkInput>;

export const ZMcpResetSurveyPreviewLinkInput = z
  .object({ surveyId, confirm: confirmArgumentFor("resetting this survey's preview link") })
  .strict();
export type TMcpResetSurveyPreviewLinkInput = z.infer<typeof ZMcpResetSurveyPreviewLinkInput>;
