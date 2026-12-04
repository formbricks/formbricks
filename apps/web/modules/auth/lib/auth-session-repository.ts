import "server-only";
import { z } from "zod";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError } from "@formbricks/types/errors";
import { validateInputs } from "@/lib/utils/validate";

const handleDatabaseError = (error: unknown): never => {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    throw new DatabaseError(error.message);
  }

  throw error;
};

/**
 * Every UNEXPIRED session token belonging to a user, read from Postgres.
 *
 * Postgres is the authoritative enumeration source here, deliberately: `session.storeSessionInDatabase`
 * is on (auth.ts), so every session has a row, whereas Better Auth's own `internalAdapter.listSessions`
 * reads the `active-sessions-<userId>` index out of `secondaryStorage` and returns an empty list when
 * that key is missing or evicted — which would silently revoke nothing.
 */
export const getSessionTokensByUserId = async (userId: string): Promise<string[]> => {
  validateInputs([userId, z.string().min(1)]);

  try {
    const sessions = await prisma.session.findMany({
      where: {
        userId,
        // Expired rows are already unusable, and including them would inflate the revocation count that
        // lands in the SSO-recovery audit event — the one place that number is read as "how many
        // sessions the squatter was holding".
        expires: { gt: new Date() },
      },
      select: {
        sessionToken: true,
      },
    });

    return sessions.map((session) => session.sessionToken);
  } catch (error) {
    return handleDatabaseError(error);
  }
};

/**
 * A user's unexpired sessions, each with its row id and token, read from Postgres like
 * `getSessionTokensByUserId`. The id names a session without the token, so it can be queued; the token is
 * what Better Auth revokes by.
 */
export const getSessionsByUserId = async (userId: string): Promise<{ id: string; token: string }[]> => {
  validateInputs([userId, z.string().min(1)]);

  try {
    const sessions = await prisma.session.findMany({
      where: { userId, expires: { gt: new Date() } },
      select: { id: true, sessionToken: true },
    });

    return sessions.map(({ id, sessionToken }) => ({ id, token: sessionToken }));
  } catch (error) {
    return handleDatabaseError(error);
  }
};

/**
 * The tokens of the user's unexpired sessions among `sessionIds`. A session that is gone, expired or not the
 * user's is left out.
 */
export const getSessionTokensByIds = async (userId: string, sessionIds: string[]): Promise<string[]> => {
  validateInputs([userId, z.string().min(1)], [sessionIds, z.array(z.string().min(1))]);
  if (sessionIds.length === 0) return [];

  try {
    const sessions = await prisma.session.findMany({
      where: { userId, id: { in: sessionIds }, expires: { gt: new Date() } },
      select: { sessionToken: true },
    });

    return sessions.map((session) => session.sessionToken);
  } catch (error) {
    return handleDatabaseError(error);
  }
};
