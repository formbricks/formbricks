import { getPublicDomain } from "@/lib/getPublicUrl";
import { getInProgressEnd, readFinishLater } from "./in-progress";

/**
 * The cookie that keeps a survey link's continue key in the browser (ADR 0119): one per distribution, never
 * readable by scripts, and ending together with the response's time.
 */

/** A distribution with its setting as stored. */
export type TFinishLaterDistribution = { id: string; finishLater: unknown };

export const getContinueCookieName = (distributionId: string): string =>
  `formbricks.in-progress.${distributionId}`;

export const readContinueCookie = (cookieHeader: string | null, distributionId: string): string | null => {
  const prefix = `${getContinueCookieName(distributionId)}=`;
  const pair = cookieHeader
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));
  return pair ? pair.slice(prefix.length) : null;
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

/** Sets or renews the key until the response's time ends under the current setting; removes it when it has. */
export const setContinueCookie = (
  response: Response,
  request: Request,
  {
    distribution,
    key,
    lastAnsweredAt,
    now,
  }: {
    distribution: TFinishLaterDistribution;
    key: string;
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
  // Without a Max-Age the browser drops it when it closes; the server still ends it after 24 hours.
  const maxAge = finishLater?.duration === "browserClose" ? "" : `Max-Age=${secondsLeft}; `;
  appendCookie(
    response,
    `${getContinueCookieName(distribution.id)}=${key}; ${maxAge}${getAttributes(request)}`
  );
};
