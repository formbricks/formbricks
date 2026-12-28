import "server-only";
import jwt from "jsonwebtoken";
import { logger } from "@formbricks/logger";
import { AUTH_SECRET } from "@/lib/constants";
import { loggableError } from "@/lib/utils/loggable-error";

const PIN_TOKEN_PURPOSE = "link_survey_pin";
const PIN_TOKEN_TTL_SECONDS = 60 * 60; // 1 hour

// The same resolved secret auth.ts hands Better Auth (see lib/constants.ts), so a better-auth-only
// deployment enforces PINs just like a legacy one.
//
// Resolved lazily inside the functions rather than at module scope: reading the constant at import
// time makes every unrelated test that mocks "@/lib/constants" (and transitively imports this module)
// fail Vitest's strict missing-export check. Deferring the access keeps import side-effect-free.
const resolvePinTokenSecret = (): string | undefined => AUTH_SECRET;

/** The Link a PIN was typed on. A token made before distributions names none and stands for the Survey link. */
type TPinTokenLink = { id: string; isSurveyLink: boolean };

export const createLinkSurveyPinToken = (surveyId: string, distributionId?: string): string => {
  const secret = resolvePinTokenSecret();
  if (!secret) {
    throw new Error("No auth secret set (BETTER_AUTH_SECRET or NEXTAUTH_SECRET)");
  }
  return jwt.sign({ surveyId, distributionId, purpose: PIN_TOKEN_PURPOSE }, secret, {
    algorithm: "HS256",
    expiresIn: PIN_TOKEN_TTL_SECONDS,
  });
};

/**
 * Whether the token proves the PIN was typed for this survey and, when `link` is given, on that Link: each
 * Link has its own PIN, so a PIN typed on one must not unlock another.
 */
export const verifyLinkSurveyPinToken = (
  token: string | null | undefined,
  surveyId: string,
  link?: TPinTokenLink
): boolean => {
  const secret = resolvePinTokenSecret();
  if (!token || !secret) {
    return false;
  }
  try {
    const payload = jwt.verify(token, secret, { algorithms: ["HS256"] }) as jwt.JwtPayload & {
      surveyId?: string;
      distributionId?: string;
      purpose?: string;
    };
    if (payload.purpose !== PIN_TOKEN_PURPOSE || payload.surveyId !== surveyId) return false;
    if (!link) return true;
    return payload.distributionId ? payload.distributionId === link.id : link.isSurveyLink;
  } catch (error) {
    logger.warn({ err: loggableError(error), surveyId }, "Invalid link survey PIN token");
    return false;
  }
};
