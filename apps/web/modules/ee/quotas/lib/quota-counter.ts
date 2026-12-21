import "server-only";
import { Prisma } from "@formbricks/database/prisma";

// Keep the before-image in Postgres. Each screening in a batch runs sequentially and
// replaces it, and the transaction-local setting disappears at commit or rollback.
// Only the boolean result crosses the wire, even for a response matching many quotas.
export const snapshotQuotaLinks = async (tx: Prisma.TransactionClient, responseId: string) => {
  await tx.$queryRaw`
    SELECT set_config('formbricks.screened_in_quotas',
      COALESCE(array_agg("quotaId")::text, '{}'), true) IS NOT NULL
    FROM "ResponseQuotaLink" WHERE "responseId" = ${responseId} AND status = 'screenedIn'
  `;
};

export const updateQuotaCounters = async (
  tx: Prisma.TransactionClient,
  responseId: string,
  wasFinished: boolean,
  screened: boolean
) => {
  // Without definitions only completion changed. No snapshot was taken in this transaction.
  const previous = screened
    ? Prisma.sql`SELECT unnest(current_setting('formbricks.screened_in_quotas')::text[]) AS id`
    : Prisma.sql`SELECT id FROM current_links`;

  // Lock in a stable order and use the setting on the locked row. A concurrent quota
  // edit either recounts after this commit or our delta uses its new setting. A counter
  // change isn't a quota edit, so leave updated_at alone.
  await tx.$executeRaw`
    WITH current_links AS (
      SELECT l."quotaId" AS id, r.finished
      FROM "ResponseQuotaLink" l JOIN "Response" r ON r.id = l."responseId"
      WHERE l."responseId" = ${responseId} AND l.status = 'screenedIn'
    ), previous AS (
      ${previous}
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
