import { Prisma } from "../../src/prisma";
import type { AutocommitDataMigrationScript } from "../../src/scripts/migration-runner";

const PAGE_SIZE = 1_000;
const TARGETS = ["knowledge_graph_organization", "knowledge_graph"] as const;

/** Triggers cover concurrent changes; bounded, idempotent seed pages cover pre-upgrade identities. */
export const seedKnowledgeGraphProjection: AutocommitDataMigrationScript = {
  id: "sznzyjoknowledgegraphseed",
  type: "data",
  name: "20261207110001_seed_knowledge_graph_projection",
  transactional: false,
  run: async ({ prisma, signal }) => {
    for (const target of TARGETS) {
      // These identifiers come only from the literal target list, never caller data.
      const table = Prisma.raw(target === "knowledge_graph" ? '"KnowledgeGraph"' : '"Organization"');
      let afterId = "";
      for (;;) {
        signal.throwIfAborted();
        const page = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
          WITH page AS (
            SELECT "id" FROM ${table} WHERE "id">${afterId} ORDER BY "id" LIMIT ${PAGE_SIZE}
          ), written AS (
            INSERT INTO "AuthzedProjectionOutbox" ("id","targetType","primaryId","isRevocation","updatedAt")
            SELECT 'kg-seed-' || md5(${target} || '|' || "id"),${target},"id",false,NOW() FROM page
            ON CONFLICT ("id") DO NOTHING
          ) SELECT "id" FROM page ORDER BY "id"
        `);
        if (page.length === 0) break;
        afterId = page[page.length - 1].id;
      }
    }
  },
};
