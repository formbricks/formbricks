import { z } from "zod";
import { ZId } from "@formbricks/types/common";

export const ZSurveySegmentInvitesParams = z.object({ surveyId: ZId }).strict();

/** The Link the invites belong to, the segment whose contacts get one, and when they stop working (none: never). */
export const ZSurveySegmentInvitesBody = z
  .object({
    distributionId: ZId,
    segmentId: ZId,
    expiresAt: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();

export type TSurveySegmentInvitesBody = z.infer<typeof ZSurveySegmentInvitesBody>;

/** The invites made, as the CSV file the Invite a segment dialog downloads. */
export type TSurveySegmentInvitesResource = {
  fileName: string;
  csvContent: string;
  count: number;
};
