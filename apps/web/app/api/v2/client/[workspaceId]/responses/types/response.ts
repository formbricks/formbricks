import { z } from "zod";
import { type TWithCalBookings } from "@formbricks/types/cal-booking";
import { ZId } from "@formbricks/types/common";
import {
  ZResponseChoiceIdsInput,
  ZResponseContinueSecret,
  ZResponseDistributionId,
  ZResponseInput,
  ZResponseLinkAnswers,
  ZResponseMarkLowQuality,
  ZResponseRequestContinueKey,
} from "@formbricks/types/responses";
import { ZSurveyInviteToken } from "@formbricks/types/survey-invite";
import { ZResponseNotShownInput } from "@formbricks/types/surveys/not-shown";
import type { TRespondentSave } from "@/modules/finish-later/lib/respondent-save";
import type { TSurveyInviteCreate } from "@/modules/survey-invites/lib/response-writes";

export const ZResponseInputV2 = ZResponseInput.omit({ userId: true }).extend({
  choiceIds: ZResponseChoiceIdsInput.optional(),
  contactId: ZId.nullish(),
  recaptchaToken: z.string().nullish(),
  // ENG-6933: one way; see `ZResponseMarkLowQuality`.
  markLowQuality: ZResponseMarkLowQuality.optional(),
  // The survey's not-shown record (ENG-6936), as on the v1 client create.
  notShown: ZResponseNotShownInput.optional(),
  // The survey invite whose link the survey runs on (ADR 0094); see `ZSurveyInviteToken`.
  inviteToken: ZSurveyInviteToken.nullish(),
  // The distribution whose link the survey runs on (ADR 0113); see `ZResponseDistributionId`.
  distributionId: ZResponseDistributionId,
  // Finish later (ADR 0119); see each schema.
  requestContinueKey: ZResponseRequestContinueKey,
  continueSecret: ZResponseContinueSecret,
  linkAnswers: ZResponseLinkAnswers,
});
// `TWithCalBookings` rides beside the parsed input, never in the schema: see `TResponseInput`. So does the
// invite a create is tied to, which the route sets once the gate let the token through: no input names it.
// Nor does any name `respondentSave`, what the route stores for Finish later.
export type TResponseInputV2 = z.infer<typeof ZResponseInputV2> &
  TWithCalBookings & { surveyInvite?: TSurveyInviteCreate; respondentSave?: TRespondentSave };
