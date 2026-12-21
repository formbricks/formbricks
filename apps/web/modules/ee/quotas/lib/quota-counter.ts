import "server-only";
import type { Prisma } from "@formbricks/database/prisma";

// The caller holds the response row through the write. Compare its actual links on either
// side of screening, so duplicate inserts, retained screenedOut links and retries are no-ops.
export const screenedInQuotaIds = async (tx: Prisma.TransactionClient, responseId: string) => {
  const links = await tx.responseQuotaLink.findMany({
    where: { responseId, status: "screenedIn" },
    select: { quotaId: true },
  });
  return links.map(({ quotaId }) => quotaId);
};

export const updateQuotaCounters = async (
  tx: Prisma.TransactionClient,
  responseId: string,
  before: string[],
  wasFinished: boolean
) => {
  // Lock in a stable order and use the setting on the locked row. A concurrent quota
  // edit either recounts after this commit or our delta uses its new setting. A counter
  // change isn't a quota edit, so leave updated_at alone.
  await tx.$executeRaw`
    WITH previous AS (
      SELECT unnest(${before}::text[]) AS id
    ), current_links AS (
      SELECT l."quotaId" AS id, r.finished
      FROM "ResponseQuotaLink" l JOIN "Response" r ON r.id = l."responseId"
      WHERE l."responseId" = ${responseId} AND l.status = 'screenedIn'
    ), changes AS (
      SELECT q.id,
        (c.id IS NOT NULL AND (q."countPartialSubmissions" OR c.finished))::int -
        (p.id IS NOT NULL AND (q."countPartialSubmissions" OR ${wasFinished}))::int AS delta
      FROM previous p FULL JOIN current_links c USING (id)
      JOIN "SurveyQuota" q ON q.id = COALESCE(p.id, c.id)
      WHERE p.id IS NULL OR c.id IS NULL OR c.finished <> ${wasFinished}
      ORDER BY q.id FOR NO KEY UPDATE OF q
    )
    UPDATE "SurveyQuota" q SET "screenedInCount" = q."screenedInCount" + changes.delta
    FROM changes WHERE q.id = changes.id AND changes.delta <> 0
  `;
};
