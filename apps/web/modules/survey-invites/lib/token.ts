import "server-only";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { readLinkToken } from "@/lib/link-token";

/**
 * Survey invite tokens and links (ADR 0091). How a token is made, checked, stored and read is shared with a
 * survey's preview link, in `lib/link-token.ts`, which documents each part.
 */
export {
  LINK_TOKEN_LENGTH as SURVEY_INVITE_TOKEN_LENGTH,
  hashLinkToken as hashSurveyInviteToken,
  isLinkTokenShape as isSurveyInviteTokenShape,
  issueLinkToken as issueSurveyInviteToken,
  readLinkToken as readSurveyInviteToken,
} from "@/lib/link-token";

/**
 * The invite link, built from the current public domain each time it is returned and never stored, so a
 * domain change moves existing invites with it. Always bare: link parameters are the caller's to append.
 */
export const buildSurveyInviteLink = (tokenEncrypted: string): string =>
  `${getPublicDomain()}/i/${readLinkToken(tokenEncrypted)}`;
