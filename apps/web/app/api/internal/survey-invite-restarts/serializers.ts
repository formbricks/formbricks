import type { TSurveyContinuedResponse } from "@formbricks/types/formbricks-surveys";

/** The invite's one response, emptied: the survey goes on in it. Null when the invite has none yet. */
export type TSurveyInviteRestartResource = { continuedResponse: TSurveyContinuedResponse | null };
