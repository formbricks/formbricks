import type { AutocommitDataMigrationScript } from "../../src/scripts/migration-runner";

const BATCH_SIZE = 1000;

/** Bounded, resumable batches, outside the transaction that added the columns. */
export const backfillKnowledgeGraphs: AutocommitDataMigrationScript = {
  id: "sawoyqkoqojcgfcrtfyligwr",
  type: "data",
  name: "20261211000001_backfill_knowledge_graphs",
  transactional: false,
  run: async ({ prisma, signal }) => {
    let afterId = "";
    while (true) {
      signal.throwIfAborted();
      const rows = await prisma.$queryRaw<{ id: string; graphId: string }[]>`
        SELECT "id", ensure_default_knowledge_graph("id") AS "graphId"
        FROM "Organization" WHERE "id" > ${afterId} ORDER BY "id" LIMIT ${BATCH_SIZE}
      `;
      if (rows.length === 0) break;
      afterId = rows[rows.length - 1].id;
    }
    for (const table of ["Workspace", "FeedbackDirectory"] as const) {
      afterId = "";
      while (true) {
        signal.throwIfAborted();
        // Table identity is one of these two constants. Values stay parameterized.
        const rows =
          table === "Workspace"
            ? await prisma.$queryRaw<{ id: string }[]>`
              WITH page AS (SELECT "id" FROM "Workspace" WHERE "id" > ${afterId} ORDER BY "id" LIMIT ${BATCH_SIZE}),
              written AS (
                UPDATE "Workspace" workspace SET "knowledgeGraphId" = graph."id"
                FROM page, "KnowledgeGraph" graph
                WHERE workspace."id" = page."id" AND workspace."knowledgeGraphId" IS NULL
                  AND graph."organizationId" = workspace."organizationId" AND graph."isDefault"
              ) SELECT "id" FROM page ORDER BY "id"
            `
            : await prisma.$queryRaw<{ id: string }[]>`
              WITH page AS (SELECT "id" FROM "FeedbackDirectory" WHERE "id" > ${afterId} ORDER BY "id" LIMIT ${BATCH_SIZE}),
              written AS (
                UPDATE "FeedbackDirectory" dataset SET "knowledgeGraphId" = graph."id"
                FROM page, "KnowledgeGraph" graph
                WHERE dataset."id" = page."id" AND dataset."knowledgeGraphId" IS NULL
                  AND graph."organizationId" = dataset."organizationId" AND graph."isDefault"
              ) SELECT "id" FROM page ORDER BY "id"
            `;
        if (rows.length === 0) break;
        afterId = rows[rows.length - 1].id;
      }
    }
    // Converges on db:push too, where a caller may have created a graph before triggers existed.
    afterId = "";
    while (true) {
      signal.throwIfAborted();
      const rows = await prisma.$queryRaw<{ id: string }[]>`
        WITH page AS (SELECT "id", "revision", "document" FROM "KnowledgeGraph"
          WHERE "id" > ${afterId} ORDER BY "id" LIMIT ${BATCH_SIZE}),
        written AS (
          INSERT INTO "KnowledgeGraphRevision" ("graphId", "revision", "document")
          SELECT "id", "revision", "document" FROM page
          ON CONFLICT ("graphId", "revision") DO NOTHING
        ) SELECT "id" FROM page ORDER BY "id"
      `;
      if (rows.length === 0) break;
      afterId = rows[rows.length - 1].id;
    }
  },
};
