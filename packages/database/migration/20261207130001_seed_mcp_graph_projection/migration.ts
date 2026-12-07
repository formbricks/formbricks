import { Prisma } from "../../src/prisma";
import type { AutocommitDataMigrationScript } from "../../src/scripts/migration-runner";

const PAGE_SIZE = 1_000;

/** Triggers cover concurrent writes. Cursor pages cover explicit selections from an existing pushed schema. */
export const seedKnowledgeGraphMcpProjection: AutocommitDataMigrationScript = {
  id: "sznzyjomcpgraphseed",
  type: "data",
  name: "20261207130001_seed_mcp_graph_projection",
  transactional: false,
  run: async ({ prisma, signal }) => {
    let afterId = "";
    for (;;) {
      signal.throwIfAborted();
      const page = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
        WITH page AS (
          SELECT DISTINCT "grantId" AS id FROM "McpKnowledgeGraphAccess"
          WHERE "grantId">${afterId} ORDER BY "grantId" LIMIT ${PAGE_SIZE}
        ), written AS (
          INSERT INTO "AuthzedProjectionOutbox" ("id","targetType","primaryId","isRevocation","updatedAt")
          SELECT 'kg-mcp-seed-' || md5(id),'knowledge_graph_mcp',id,false,NOW() FROM page
          ON CONFLICT ("id") DO NOTHING
        ) SELECT id FROM page ORDER BY id
      `);
      if (page.length === 0) break;
      afterId = page[page.length - 1].id;
    }
  },
};
