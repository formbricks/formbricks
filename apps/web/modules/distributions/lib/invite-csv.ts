import type { SurveyInviteZodType } from "@formbricks/api-v3-schemas";
import { toCsvLine } from "@/lib/utils/csv-cell";

/** The CSV "Generate links" downloads: one invite link per row, for the creator to hand out. */
export const buildInviteLinksCsv = (
  invites: readonly Pick<SurveyInviteZodType, "id" | "link" | "expiresAt">[]
): string =>
  [
    toCsvLine(["Invite ID", "Invite link", "Expires at"]),
    ...invites.map((invite) => toCsvLine([invite.id, invite.link, invite.expiresAt])),
  ].join("");
