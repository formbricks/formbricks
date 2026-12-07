import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { getPgConnectionConfig } from "../../src/pg-connection-config";
import { PrismaClient } from "../../src/prisma";
import { createPrismaPgAdapter } from "../../src/prisma-adapter";
import { seedKnowledgeGraphMcpProjection } from "./migration";

const databaseUrl = process.env.ONLINE_UPGRADE_TEST_DATABASE_URL;
describe.runIf(databaseUrl)("Named OAuth graph reach bootstrap against PostgreSQL", () => {
  const schema = `graph_mcp_bootstrap_${randomUUID().replaceAll("-", "")}`;
  const client = new Client(databaseUrl ? getPgConnectionConfig(databaseUrl) : undefined);
  let prisma: PrismaClient | undefined;
  beforeAll(async () => {
    await client.connect();
    await client.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}"`);
    await client.query(`
      CREATE TABLE "McpKnowledgeGraphAccess" (LIKE public."McpKnowledgeGraphAccess" INCLUDING ALL);
      CREATE TABLE "AuthzedProjectionOutbox" (LIKE public."AuthzedProjectionOutbox" INCLUDING ALL);
      INSERT INTO "McpKnowledgeGraphAccess" ("grantId","organizationId","updatedAt")
        SELECT 'grant_'||lpad(n::text,5,'0'),'synthetic-org-'||o,NOW() FROM generate_series(1,1105) n CROSS JOIN generate_series(1,2) o;
    `);
    const scoped = new URL(databaseUrl!);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    prisma = new PrismaClient({ adapter: createPrismaPgAdapter(scoped.toString()).adapter });
  });
  afterAll(async () => {
    await prisma?.$disconnect();
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  });
  test("seeds every old identity across page boundaries and reruns without duplicate work", async () => {
    if (!prisma) throw new Error("Migration test database was not initialized");
    for (let attempt = 0; attempt < 2; attempt++) {
      await seedKnowledgeGraphMcpProjection.run({ prisma, signal: AbortSignal.timeout(30_000) });
    }
    const { rows } = await client.query<{ target: string; count: number; revocations: number }>(`
      SELECT "targetType" AS target,count(*)::int AS count,count(*) FILTER(WHERE "isRevocation")::int AS revocations
      FROM "AuthzedProjectionOutbox" GROUP BY "targetType" ORDER BY "targetType"
    `);
    expect(rows).toEqual([{ target: "knowledge_graph_mcp", count: 1105, revocations: 0 }]);
    expect(
      (
        await client.query(`SELECT "primaryId" FROM "AuthzedProjectionOutbox"
      WHERE "targetType"='knowledge_graph_mcp' ORDER BY "primaryId" DESC LIMIT 1`)
      ).rows
    ).toEqual([{ primaryId: "grant_01105" }]);
  });
});
