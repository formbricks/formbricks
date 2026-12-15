import { z } from "zod";
import { ZSurveyInviteToken } from "@formbricks/types/survey-invite";

/**
 * `POST /api/internal/survey-invite-opens`: the token of the invite link the page was opened with. Its shape
 * (22 letters and digits) is checked before any read, where a miss is counted; the schema only bounds it.
 */
export const ZSurveyInviteOpenBody = z.object({ token: ZSurveyInviteToken }).strict();

export type TSurveyInviteOpenBody = z.infer<typeof ZSurveyInviteOpenBody>;
