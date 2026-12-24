import { createId } from "@paralleldrive/cuid2";
import { logger } from "@formbricks/logger";
import type { MigrationScript } from "../../src/scripts/migration-runner";

const CHUNK_SIZE = 5000;

/**
 * ENG-8343 (ADRs 0114, 0116): gives every link survey its Survey link, an active Link distribution named
 * "Survey link" that keeps the address `/s/{surveyId}`, with the survey's link settings copied over: PIN,
 * email verification, reCAPTCHA, share card and pretty URL. A survey with single-use links on gets "Only
 * people with an invite"; its single-use links made before keep working until 7.0.
 *
 * Surveys created from the schema step on get theirs from the `distribution_survey_link` trigger, so this
 * only covers the ones that existed before. Surveys are read by id in chunks (a keyset cursor) and the copy
 * happens in SQL. Only link surveys still without a Survey link are touched, so a rerun converges and an
 * empty database is a no-op. Ids are cuids made here, like the app's: the API validates ids as cuid2.
 */
export const createSurveyLinks: MigrationScript = {
  type: "data",
  id: "d7m2q9xk4v1c8rz5t0bn3hwe",
  name: "20261222120001_create_survey_links",
  run: async ({ tx }) => {
    let afterId = "";
    let created = 0;
    for (;;) {
      const surveys = await tx.$queryRaw<{ id: string }[]>`
        SELECT s."id"
        FROM "Survey" s
        WHERE s."id" > ${afterId} AND s."type" = 'link'
          AND NOT EXISTS (SELECT 1 FROM "Distribution" d WHERE d."surveyId" = s."id" AND d."isSurveyLink")
        ORDER BY s."id"
        LIMIT ${CHUNK_SIZE}
      `;
      if (surveys.length === 0) break;
      afterId = surveys[surveys.length - 1].id;

      const surveyIds = surveys.map(({ id }) => id);
      const distributionIds = surveyIds.map(() => createId());
      created += await tx.$executeRaw`
        INSERT INTO "Distribution" (
          "id", "created_at", "updated_at", "name", "type", "status", "isSurveyLink", "surveyId", "workspaceId",
          "access", "pin", "isVerifyEmailEnabled", "recaptcha", "metadata", "slug"
        )
        SELECT i."distributionId", now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC', 'Survey link', 'link',
          'active', true, s."id", s."workspaceId",
          CASE WHEN s."singleUse"->>'enabled' = 'true' THEN 'invite_only' ELSE 'anyone' END::"DistributionAccess",
          s."pin", s."isVerifyEmailEnabled", s."recaptcha", s."metadata", s."slug"
        FROM unnest(${surveyIds}::TEXT[], ${distributionIds}::TEXT[]) AS i("surveyId", "distributionId")
        JOIN "Survey" s ON s."id" = i."surveyId"
        ON CONFLICT ("surveyId") WHERE "isSurveyLink" DO NOTHING
      `;
    }

    logger.info({ created }, "Distributions: created a Survey link per link survey");
  },
};
