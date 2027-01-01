import "server-only";
import { randomBytes } from "node:crypto";
import { prisma } from "@formbricks/database";
import { CONTINUE_SECRET_LENGTH } from "@formbricks/types/responses";
import { constantTimeEqual, hashSha256 } from "@/lib/crypto";

/**
 * The key that lets one browser read a response's earlier answers (ADR 0124): `<response ID>.<secret>`. The ID
 * finds the row, so the hash needs no index on a very large table; it proves nothing. The secret is 256 random
 * bits, stored only as its SHA-256 hash. Never log a key, and never put it in a URL.
 */

const KEY_SHAPE = new RegExp(String.raw`^([0-9a-z]{20,40})\.([\w-]{${CONTINUE_SECRET_LENGTH}})$`);

/** The response a key names and its secret's hash; null for anything that isn't a key. */
const parseContinueKey = (key: string): { responseId: string; hash: string } | null => {
  const [, responseId, secret] = KEY_SHAPE.exec(key) ?? [];
  return responseId ? { responseId, hash: hashSha256(secret) } : null;
};

export const createContinueSecret = (): string => randomBytes(32).toString("base64url");

export const hashContinueSecret = (secret: string): string => hashSha256(secret);

export const issueContinueSecret = (): { secret: string; hash: string } => {
  const secret = createContinueSecret();
  return { secret, hash: hashContinueSecret(secret) };
};

export const formatContinueKey = (responseId: string, secret: string): string => `${responseId}.${secret}`;

const continuedResponseSelect = {
  id: true,
  surveyId: true,
  distributionId: true,
  finished: true,
  lastAnsweredAt: true,
  continueKeyHash: true,
} as const;

export type TResponseOfContinueKey = {
  id: string;
  surveyId: string;
  distributionId: string | null;
  finished: boolean;
  lastAnsweredAt: Date | null;
  /** Whether the secret is the response's. False once anyone finished it, which removes the hash. */
  isKeyValid: boolean;
};

/**
 * The response a key names, and whether the key is right. The caller still checks that it belongs to the
 * survey or distribution at hand, and must answer alike for every reason not to continue.
 */
export const findResponseByContinueKey = async (key: string): Promise<TResponseOfContinueKey | null> => {
  const parsed = parseContinueKey(key);
  if (!parsed) return null;
  const response = await prisma.response.findUnique({
    where: { id: parsed.responseId },
    select: continuedResponseSelect,
  });
  if (!response) return null;
  const { continueKeyHash, ...row } = response;
  return { ...row, isKeyValid: constantTimeEqual(continueKeyHash ?? "", parsed.hash) };
};

/**
 * Ends a key on the server (Restart): from then on nobody gets the response's answers back with it. The response
 * itself didn't change, so its `updated_at` stays: a teammate would otherwise see it as just edited. A wrong key,
 * or one of another distribution, changes nothing.
 */
export const endContinueKey = async (key: string, distributionId: string): Promise<void> => {
  const parsed = parseContinueKey(key);
  if (!parsed) return;
  await prisma.$executeRaw`
    UPDATE "Response" SET "continueKeyHash" = NULL
    WHERE "id" = ${parsed.responseId}
      AND "distributionId" = ${distributionId}
      AND "continueKeyHash" = ${parsed.hash}`;
};

/** The same for a website survey's key, which counts only for that survey in that workspace. */
export const endWebsiteContinueKey = async (
  key: string,
  { surveyId, workspaceId }: { surveyId: string; workspaceId: string }
): Promise<void> => {
  const parsed = parseContinueKey(key);
  if (!parsed) return;
  await prisma.$executeRaw`
    UPDATE "Response" SET "continueKeyHash" = NULL
    WHERE "id" = ${parsed.responseId}
      AND "surveyId" = (
        SELECT "id" FROM "Survey"
        WHERE "id" = ${surveyId} AND "workspaceId" = ${workspaceId} AND "type" = 'app'
      )
      AND "continueKeyHash" = ${parsed.hash}`;
};
