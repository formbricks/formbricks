import "server-only";
import { can } from "@/lib/authorization";

/**
 * Whether the signed-in member may change a survey's distributions and invites, so the pages show the
 * controls only to them: their workspace role must write, and the survey itself must let them edit it,
 * which a restricted survey refuses to a member who may only see it. The API checks the same.
 */
export const canEditDistributions = async ({
  userId,
  surveyId,
  isReadOnly,
}: {
  userId: string;
  surveyId: string;
  isReadOnly: boolean;
}): Promise<boolean> =>
  !isReadOnly && (await can({ type: "user", id: userId }, "survey.write", { type: "survey", id: surveyId }));
