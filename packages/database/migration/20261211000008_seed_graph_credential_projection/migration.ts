import { Prisma } from "../../src/prisma";
import type { AutocommitDataMigrationScript } from "../../src/scripts/migration-runner";

const PAGE_SIZE = 1_000;

/** Concurrent changes are covered by triggers; these idempotent pages cover existing explicit grants. */
export const seedKnowledgeGraphApiKeyProjection: AutocommitDataMigrationScript = {
  id: "sznzyjographcredentialseed",
  type: "data",
  name: "20261211000008_seed_graph_credential_projection",
  transactional: false,
  run: async ({ prisma, signal }) => {
    let afterId = "";
    for (;;) {
      signal.throwIfAborted();
      const page = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
        WITH page AS (
          SELECT "apiKeyId" AS id FROM "ApiKeyKnowledgeGraphAccess"
          WHERE "apiKeyId">${afterId} ORDER BY "apiKeyId" LIMIT ${PAGE_SIZE}
        ), written AS (
          INSERT INTO "AuthzedProjectionOutbox" ("id","targetType","primaryId","isRevocation","updatedAt")
          SELECT 'kg-key-seed-' || md5(id),'knowledge_graph_api_key',id,false,NOW() FROM page
          ON CONFLICT ("id") DO NOTHING
        ) SELECT id FROM page ORDER BY id
      `);
      if (page.length === 0) break;
      afterId = page[page.length - 1].id;
    }
  },
};
