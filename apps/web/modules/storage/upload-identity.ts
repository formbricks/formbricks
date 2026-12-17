import "server-only";
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { type TUploadPrivateFileRequest, ZUploadRetryToken } from "@formbricks/types/storage";
import { AUTH_SECRET } from "@/lib/constants";

const UPLOAD_RETRY_TTL_SECONDS = 24 * 60 * 60;
const claims = z.object({
  purpose: z.literal("survey_upload_retry_v1"),
  fileId: z.uuid(),
  scope: z.string(),
  exp: z.number().int().positive(),
});

export const getUploadRetryContext = (input: TUploadPrivateFileRequest) =>
  input.retryUpload ? { token: input.uploadToken } : undefined;

/** A short-lived write capability, never derivable from an observed attachment URL. */
export const getUploadIdentity = (
  filePath: string,
  fileName: string,
  token?: string
): { fileId: string; token: string } | null => {
  if (!AUTH_SECRET) throw new Error("Upload retries require an authentication secret");
  const scope = JSON.stringify([filePath, fileName]);
  if (token !== undefined) {
    if (!ZUploadRetryToken.safeParse(token).success) return null;
    try {
      const parsed = claims.safeParse(jwt.verify(token, AUTH_SECRET, { algorithms: ["HS256"] }));
      if (!parsed.success || parsed.data.scope !== scope) return null;
      // Renew the storage policy, never the capability's original expiry.
      return { fileId: parsed.data.fileId, token };
    } catch (error) {
      if (error instanceof jwt.JsonWebTokenError) return null;
      throw error;
    }
  }
  const fileId = randomUUID();
  const issuedToken = jwt.sign({ purpose: "survey_upload_retry_v1", fileId, scope }, AUTH_SECRET, {
    algorithm: "HS256",
    expiresIn: UPLOAD_RETRY_TTL_SECONDS,
  });
  return ZUploadRetryToken.safeParse(issuedToken).success ? { fileId, token: issuedToken } : null;
};
