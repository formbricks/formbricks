import "server-only";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/lib/utils/loggable-error";

/**
 * How stale `ApiKey.lastUsedAt` may get. The API keys list shows it as relative time ("3 minutes ago"),
 * so a busy key costs at most one write per interval and the list never looks out of date.
 */
export const API_KEY_LAST_USED_WRITE_INTERVAL_MS = 30 * 1000;

/**
 * Record that an API key just authenticated a request. Call it after the key is verified, with the
 * `lastUsedAt` the lookup already read.
 *
 * - A key used within the interval returns at once: no query on the hot path.
 * - Otherwise one conditional write, so concurrent requests for the same stale key update it once and
 *   the timestamp never moves backwards.
 * - Fire-and-forget: the request never waits for the write, and a failed write is logged, not thrown.
 */
export const touchApiKeyLastUsed = (apiKey: { id: string; lastUsedAt: Date | null }): void => {
  const now = Date.now();
  if (apiKey.lastUsedAt && apiKey.lastUsedAt.getTime() > now - API_KEY_LAST_USED_WRITE_INTERVAL_MS) {
    return;
  }

  prisma.apiKey
    .updateMany({
      where: {
        id: apiKey.id,
        OR: [
          { lastUsedAt: null },
          { lastUsedAt: { lte: new Date(now - API_KEY_LAST_USED_WRITE_INTERVAL_MS) } },
        ],
      },
      data: { lastUsedAt: new Date(now) },
    })
    .catch((error: unknown) => {
      // Name and frames only: a Prisma error message can quote the query.
      logger.error({ ...loggableError(error), apiKeyId: apiKey.id }, "Failed to record API key usage");
    });
};
