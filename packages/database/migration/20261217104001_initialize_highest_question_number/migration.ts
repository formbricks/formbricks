import type { AutocommitDataMigrationScript } from "../../src/scripts/migration-runner";

const PAGE_SIZE = 250;

// The trigger owns the value. Touch only the counter so each row is initialized from its locked
// document without changing updated_at. Inserts and edits during the upgrade already run the trigger.
export const initializeHighestQuestionNumber: AutocommitDataMigrationScript = {
  id: "bkdxoltyxno34edfnvx9vbb5",
  type: "data",
  name: "20261217104001_initialize_highest_question_number",
  transactional: false,
  run: async ({ prisma, signal }) => {
    let afterId = "";
    for (;;) {
      signal.throwIfAborted();
      const [{ lastId }] = await prisma.$queryRaw<{ lastId: string | null }[]>`
        WITH page AS (
          SELECT id FROM "Survey" WHERE id > ${afterId} ORDER BY id LIMIT ${PAGE_SIZE}
        ), initialized AS (
          UPDATE "Survey" s SET "highestQuestionNumber" = DEFAULT
          FROM page WHERE s.id = page.id AND s."highestQuestionNumber" = 0
            AND (cardinality(s.blocks) > 0 OR s.questions <> '[]'::jsonb)
        )
        SELECT max(id) AS "lastId" FROM page
      `;
      if (lastId === null) return;
      afterId = lastId;
    }
  },
};
