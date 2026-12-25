import { z } from "zod";
import { ZSurveyInviteToken } from "@formbricks/types/survey-invite";

/** `POST /api/internal/survey-invite-restarts`: the token of the invite link the page was opened with. */
export const ZSurveyInviteRestartBody = z.object({ token: ZSurveyInviteToken }).strict();

export type TSurveyInviteRestartBody = z.infer<typeof ZSurveyInviteRestartBody>;
