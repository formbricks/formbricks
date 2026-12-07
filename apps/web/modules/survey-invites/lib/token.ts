import "server-only";
import { randomBytes } from "node:crypto";
import { ENCRYPTION_KEY } from "@/lib/constants";
import { hashSha256, symmetricDecrypt, symmetricEncrypt } from "@/lib/crypto";
import { getPublicDomain } from "@/lib/getPublicUrl";

/**
 * Survey invite tokens and links (ADR 0091), stored the way the Webhook Secret URL stores its token
 * (ADR 0057, `modules/ee/workflows/lib/webhook/token.ts`): a SHA-256 hash to find the invite and a copy
 * encrypted with `ENCRYPTION_KEY` to return the same link again. A 131-bit random value needs no slow hash.
 *
 * The token is random rather than derived from the invite's ID: the ID travels to API callers, workflow
 * runs and response payloads, so a derived token could be rebuilt by anyone holding the server key.
 */

const TOKEN_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** 22 base62 characters, about 131 bits. Letters and digits only, which mail, SMS and chat apps never cut. */
export const SURVEY_INVITE_TOKEN_LENGTH = 22;

/** The largest byte value that maps onto the alphabet without bias: 248 = 4 × 62. */
const UNBIASED_BYTE_LIMIT = Math.floor(256 / TOKEN_ALPHABET.length) * TOKEN_ALPHABET.length;

const TOKEN_SHAPE = new RegExp(`^[0-9A-Za-z]{${SURVEY_INVITE_TOKEN_LENGTH}}$`);

const randomToken = (): string => {
  let token = "";
  while (token.length < SURVEY_INVITE_TOKEN_LENGTH) {
    // Rejection sampling: a byte at or above the limit would favour the first characters.
    for (const byte of randomBytes(SURVEY_INVITE_TOKEN_LENGTH * 2)) {
      if (byte >= UNBIASED_BYTE_LIMIT) continue;
      token += TOKEN_ALPHABET[byte % TOKEN_ALPHABET.length];
      if (token.length === SURVEY_INVITE_TOKEN_LENGTH) break;
    }
  }
  return token;
};

export type TIssuedSurveyInviteToken = { token: string; hash: string; encrypted: string };

/** A new token with its two stored forms. The plaintext goes no further than the caller that issued it. */
export const issueSurveyInviteToken = (): TIssuedSurveyInviteToken => {
  const token = randomToken();
  return { token, hash: hashSurveyInviteToken(token), encrypted: symmetricEncrypt(token, ENCRYPTION_KEY) };
};

/** What an invite is found by. */
export const hashSurveyInviteToken = (token: string): string => hashSha256(token);

/** Whether a value can be a token at all; anything else is refused before any database read. */
export const isSurveyInviteTokenShape = (value: string): boolean => TOKEN_SHAPE.test(value);

/**
 * The invite link, built from the current public domain each time it is returned and never stored, so a
 * domain change moves existing invites with it. Always bare: link parameters are the caller's to append.
 */
export const buildSurveyInviteLink = (tokenEncrypted: string): string =>
  `${getPublicDomain()}/i/${readSurveyInviteToken(tokenEncrypted)}`;

/** The token in plaintext, from its stored encrypted copy. */
export const readSurveyInviteToken = (tokenEncrypted: string): string =>
  symmetricDecrypt(tokenEncrypted, ENCRYPTION_KEY);
