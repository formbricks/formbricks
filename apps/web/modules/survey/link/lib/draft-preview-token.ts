import "server-only";
import jwt from "jsonwebtoken";
import { AUTH_SECRET } from "@/lib/constants";

const DRAFT_PREVIEW_TOKEN_PURPOSE = "distribution_draft_preview";
const DRAFT_PREVIEW_TOKEN_TTL_SECONDS = 60 * 60; // 1 hour

/**
 * Lets the editor's preview of a draft show its survey, while the draft's link stays closed to everyone
 * else. The preview runs in a sandboxed iframe, possibly on another domain, so it can't rely on the session.
 * Hand it only to someone who may see the survey.
 */
export const createDraftPreviewToken = (distributionId: string): string => {
  if (!AUTH_SECRET) {
    throw new Error("No auth secret set (BETTER_AUTH_SECRET or NEXTAUTH_SECRET)");
  }
  return jwt.sign({ distributionId, purpose: DRAFT_PREVIEW_TOKEN_PURPOSE }, AUTH_SECRET, {
    algorithm: "HS256",
    expiresIn: DRAFT_PREVIEW_TOKEN_TTL_SECONDS,
  });
};

export const verifyDraftPreviewToken = (token: string | undefined, distributionId: string): boolean => {
  if (!token || !AUTH_SECRET) return false;
  try {
    const payload = jwt.verify(token, AUTH_SECRET, { algorithms: ["HS256"] }) as jwt.JwtPayload;
    return payload.purpose === DRAFT_PREVIEW_TOKEN_PURPOSE && payload.distributionId === distributionId;
  } catch {
    // Expired or tampered with: the draft's link stays closed.
    return false;
  }
};
