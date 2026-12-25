import "server-only";
import { createHmac } from "node:crypto";
import { ENCRYPTION_KEY } from "@/lib/constants";
import { constantTimeEqual } from "@/lib/crypto";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { getInProgressEnd, readFinishLater } from "./in-progress";

/**
 * The cookie that keeps a survey link's continue key in the browser (ADR 0119): one per distribution, never
 * readable by scripts, and ending together with the response's time. Its value is the key,
 * `<response ID>.<secret>`, and then, on an email embed's link, `.<fingerprint>` of the answers that link brought.
 */

/** A distribution with its setting as stored. */
export type TFinishLaterDistribution = { id: string; finishLater: unknown };

export const getContinueCookieName = (distributionId: string): string =>
  `formbricks.in-progress.${distributionId}`;

type TCookieValue = { key: string; fingerprint: string | undefined };

const readCookieValue = (cookieHeader: string | null, distributionId: string): TCookieValue | null => {
  const prefix = `${getContinueCookieName(distributionId)}=`;
  const pair = cookieHeader
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));
  if (!pair) return null;
  const [responseId, secret, fingerprint] = pair.slice(prefix.length).split(".");
  return { key: secret === undefined ? responseId : `${responseId}.${secret}`, fingerprint };
};

/** The key alone, without the fingerprint. */
export const readContinueCookie = (cookieHeader: string | null, distributionId: string): string | null =>
  readCookieValue(cookieHeader, distributionId)?.key ?? null;

/**
 * Answers are easy to guess, so a plain hash of "4" would tell the answer to whoever sees the cookie. This one
 * needs the server's own secret, and the key makes it differ per response. Never log it or put it in a URL.
 */
const getFingerprint = (key: string, linkAnswers: string): string =>
  createHmac("sha256", ENCRYPTION_KEY).update(`link-answers:${key}:${linkAnswers}`).digest("base64url");

/**
 * Whether the link brings other answers than the last ones applied: a new click, not a reload. A cookie without a
 * fingerprint had none applied yet.
 */
export const isNewLinkClick = (
  cookieHeader: string | null,
  distributionId: string,
  linkAnswers: string | undefined
): boolean => {
  const cookie = readCookieValue(cookieHeader, distributionId);
  if (!cookie || !linkAnswers) return false;
  return !constantTimeEqual(cookie.fingerprint ?? "", getFingerprint(cookie.key, linkAnswers));
};

/** By the address respondents use, or a proxy that ended TLS in front of an instance configured without it. */
const isHttps = (request: Request): boolean =>
  getPublicDomain().startsWith("https://") ||
  request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase() === "https";

/**
 * Over HTTPS one shape works on our own page and in an embed on another website. Over plain HTTP a browser
 * refuses `SameSite=None`, so embeds don't continue there.
 */
const getAttributes = (request: Request): string =>
  `Path=/; HttpOnly; ${isHttps(request) ? "Secure; SameSite=None; Partitioned" : "SameSite=Lax"}`;

const appendCookie = (response: Response, value: string): void =>
  response.headers.append("Set-Cookie", value);

export const clearContinueCookie = (response: Response, request: Request, distributionId: string): void =>
  appendCookie(
    response,
    `${getContinueCookieName(distributionId)}=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; ${getAttributes(request)}`
  );

/**
 * Sets or renews the key until the response's time ends under the current setting; removes it when it has.
 * `linkAnswers` are the link's answers this save stored; without them the fingerprint stays as it is.
 */
export const setContinueCookie = (
  response: Response,
  request: Request,
  {
    distribution,
    key,
    linkAnswers,
    lastAnsweredAt,
    now,
  }: {
    distribution: TFinishLaterDistribution;
    key: string;
    linkAnswers?: string;
    lastAnsweredAt: Date | null;
    now: Date;
  }
): void => {
  const finishLater = readFinishLater(distribution.finishLater);
  const end = getInProgressEnd(finishLater, lastAnsweredAt);
  const secondsLeft = end ? Math.floor((end.getTime() - now.getTime()) / 1000) : 0;
  if (secondsLeft <= 0) {
    clearContinueCookie(response, request, distribution.id);
    return;
  }
  const stored = readCookieValue(request.headers.get("cookie"), distribution.id);
  const keptFingerprint = stored?.key === key ? stored.fingerprint : undefined;
  const fingerprint = linkAnswers ? getFingerprint(key, linkAnswers) : keptFingerprint;
  const value = fingerprint ? `${key}.${fingerprint}` : key;
  // Without a Max-Age the browser drops it when it closes; the server still ends it after 24 hours.
  const maxAge = finishLater?.duration === "browserClose" ? "" : `Max-Age=${secondsLeft}; `;
  appendCookie(
    response,
    `${getContinueCookieName(distribution.id)}=${value}; ${maxAge}${getAttributes(request)}`
  );
};
