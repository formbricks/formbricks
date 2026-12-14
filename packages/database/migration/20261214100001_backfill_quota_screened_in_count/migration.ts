import type { MigrationScript } from "../../src/scripts/migration-runner";

type TMigrationTx = {
  $executeRaw: (query: TemplateStringsArray, ...values: readonly unknown[]) => Promise<number>;
};

/**
 * `SurveyQuota.screenedInCount` (20261214100000) starts at what `handleQuotas`' `groupBy` counts today
 * (apps/web/modules/ee/quotas/lib/utils.ts): the quota's `screenedIn` links whose response counts, because
 * the quota counts partial submissions or the response is finished.
 *
 * Idempotent: every quota is recounted, and only a quota whose stored count differs is written, so a second
 * run changes nothing unless links changed since. The app doesn't keep the count yet, so the release that
 * starts reading it runs this again (ENG-3784). Each quota is counted through the
 * `ResponseQuotaLink (quotaId, status)` index. One statement inside the runner's transaction; it locks only
 * the quota rows it updates, which response writes read but never write. No-op on a fresh database.
 * `updated_at` is not touched: this is not an edit of the quota.
 */
export const backfillQuotaScreenedInCount: MigrationScript = {
  type: "data",
  id: "ytrbr75wqn3bn7xus4pf2c3z",
  name: "20261214100001_backfill_quota_screened_in_count",
  run: async ({ tx }) => {
    const migrationTx = tx as unknown as TMigrationTx;

    const quotasUpdated = await migrationTx.$executeRaw`
      UPDATE "SurveyQuota" q
      SET "screenedInCount" = c."count"
      FROM (
        SELECT sq."id",
          (
            SELECT count(*)::integer
            FROM "ResponseQuotaLink" l
            JOIN "Response" r ON r."id" = l."responseId"
            WHERE l."quotaId" = sq."id"
              AND l."status" = 'screenedIn'
              AND (sq."countPartialSubmissions" OR r."finished")
          ) AS "count"
        FROM "SurveyQuota" sq
      ) c
      WHERE q."id" = c."id" AND q."screenedInCount" <> c."count"
    `;

    console.log(
      `Quota screened-in count backfill: ${JSON.stringify({ quotasUpdated: Number(quotasUpdated) })}`
    );
  },
};
