import "server-only";
import { getPublicDomain } from "@/lib/getPublicUrl";
import {
  LINK_TOKEN_LENGTH,
  hashLinkToken,
  isLinkTokenShape,
  issueLinkToken,
  readLinkToken,
} from "@/lib/link-token";

/**
 * Survey invite tokens and links (ADR 0091). How a token is made and stored is shared with a survey's
 * preview link, in `lib/link-token.ts`.
 */

export const SURVEY_INVITE_TOKEN_LENGTH = LINK_TOKEN_LENGTH;

/** A new token with its two stored forms. The plaintext goes no further than the caller that issued it. */
export const issueSurveyInviteToken = issueLinkToken;

/** What an invite is found by. */
export const hashSurveyInviteToken = hashLinkToken;

/** Whether a value can be a token at all; anything else is refused before any database read. */
export const isSurveyInviteTokenShape = isLinkTokenShape;

/** The token in plaintext, from its stored encrypted copy. */
export const readSurveyInviteToken = readLinkToken;

/**
 * The invite link, built from the current public domain each time it is returned and never stored, so a
 * domain change moves existing invites with it. Always bare: link parameters are the caller's to append.
 */
export const buildSurveyInviteLink = (tokenEncrypted: string): string =>
  `${getPublicDomain()}/i/${readSurveyInviteToken(tokenEncrypted)}`;
