import "server-only";
import { addOAuthServerContext, getOAuthState } from "better-auth/api";
import { cookies } from "next/headers";
import { createHmac } from "node:crypto";
import { AUTH_SECRET } from "@/lib/constants";
import { constantTimeEqual, hashSha256 } from "@/lib/crypto";
import { SETUP_PROOF_COOKIE_BASE_NAME } from "@/lib/instance/setup-proof-cookie";
import { getSetupToken, isSetupTokenRequired } from "@/lib/instance/setup-token";
import { USE_SECURE_COOKIES } from "@/modules/auth/lib/auth-cookies";

/**
 * Who may create the first administrator of a fresh instance: the one gate email sign-up and SSO share
 * (ENG-7531).
 *
 * The setup page takes the token once and gets a setup proof back: a signed, short-lived, HttpOnly cookie.
 * SSO needs it, since the callback that creates the account comes back from the identity provider with no
 * form to carry a token, and the token itself must never travel in a URL. A sign-up request may also carry
 * the token directly, which is how an automated install does it.
 *
 * Callers check that the instance is fresh first, so neither the token nor a proof is worth anything once
 * setup is done.
 */

const PROOF_DOMAIN = "formbricks.setup_proof.v1";

/** Long enough to sign in at an identity provider, short enough that a shared browser is no standing risk. */
export const SETUP_PROOF_TTL_SECONDS = 10 * 60;

/** `__Host-` on HTTPS, so a sibling subdomain cannot plant one (as for the SSO recovery proof). */
export const SETUP_PROOF_COOKIE_NAME = `${USE_SECURE_COOKIES ? "__Host-" : ""}${SETUP_PROOF_COOKIE_BASE_NAME}`;

export const SETUP_PROOF_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: USE_SECURE_COOKIES,
  path: "/",
  // `lax`: the SSO callback is a cross-site top-level navigation, on which `strict` would withhold it.
  sameSite: "lax",
  maxAge: SETUP_PROOF_TTL_SECONDS,
} as const;

export type TSetupCredentials = {
  /** The token itself, from the sign-up request's body. */
  setupToken?: string;
  /** The value of the setup proof cookie. */
  setupProof?: string;
};

const signProof = (secret: string, expiresAt: string, setupToken: string): string =>
  createHmac("sha256", secret).update(`${PROOF_DOMAIN}\n${expiresAt}\n${setupToken}`).digest("base64url");

/** Signed over the token too, so replacing the token ends every proof given out for the old one. */
const createSetupProof = (setupToken: string): string => {
  if (!AUTH_SECRET) throw new Error("No auth secret set (BETTER_AUTH_SECRET or NEXTAUTH_SECRET)");
  const expiresAt = String(Math.floor(Date.now() / 1000) + SETUP_PROOF_TTL_SECONDS);
  return `${expiresAt}.${signProof(AUTH_SECRET, expiresAt, setupToken)}`;
};

const isValidSetupProof = (proof: string, setupToken: string): boolean => {
  if (!AUTH_SECRET) return false;
  const [expiresAt, signature, ...rest] = proof.split(".");
  if (!expiresAt || !signature || rest.length > 0) return false;
  // The signature first: until it holds, the expiry is only what the caller wrote.
  if (!constantTimeEqual(signature, signProof(AUTH_SECRET, expiresAt, setupToken))) return false;
  return Number(expiresAt) > Date.now() / 1000;
};

/**
 * Whether these credentials allow creating the first administrator. True without any where no token is
 * required (`isSetupTokenRequired`). Refuses when the token to compare with is missing or unreadable, and
 * throws when the database cannot be read: neither lets anyone in.
 */
export const isSetupAuthorized = async ({
  setupToken,
  setupProof,
}: TSetupCredentials = {}): Promise<boolean> => {
  if (!isSetupTokenRequired()) return true;
  if (!setupToken && !setupProof) return false;

  const expected = await getSetupToken();
  if (!expected) return false;
  if (setupToken && constantTimeEqual(setupToken, expected)) return true;
  return Boolean(setupProof) && isValidSetupProof(setupProof ?? "", expected);
};

/** The proof for a correct token, or null for a wrong one or where no token is in use. */
export const exchangeSetupTokenForProof = async (setupToken: string): Promise<string | null> => {
  if (!isSetupTokenRequired()) return null;
  const expected = await getSetupToken();
  if (!expected || !constantTimeEqual(setupToken, expected)) return null;
  return createSetupProof(expected);
};

/** The setup proof the current request's browser holds, if any. */
export const readSetupProofCookie = async (): Promise<string | undefined> =>
  (await cookies()).get(SETUP_PROOF_COOKIE_NAME)?.value;

/** Where the OAuth state keeps the hash of the proof its flow started with. */
const OAUTH_CONTEXT_KEY = "setupProofHash";

/**
 * Tie the SSO sign-in that is starting to this browser's setup proof. Without it, someone else's unfinished
 * sign-in, opened in the owner's browser, would claim the instance with the owner's proof: the state cookie
 * that should prevent that is only `__Secure-`, so a sibling subdomain can plant one.
 *
 * Only a hash goes into the state, which is stored on the server for longer than the proof is valid.
 */
export const bindSetupProofToSsoSignIn = async (proof: string | null): Promise<void> => {
  if (proof) await addOAuthServerContext({ [OAUTH_CONTEXT_KEY]: hashSha256(proof) });
};

/** On an SSO callback: the browser's setup proof, but only if the sign-in being completed started with it. */
export const getBoundSetupProof = async (proof: string | null): Promise<string | undefined> => {
  if (!proof) return undefined;
  const boundHash = (await getOAuthState())?.serverContext?.[OAUTH_CONTEXT_KEY];
  return typeof boundHash === "string" && constantTimeEqual(boundHash, hashSha256(proof)) ? proof : undefined;
};
