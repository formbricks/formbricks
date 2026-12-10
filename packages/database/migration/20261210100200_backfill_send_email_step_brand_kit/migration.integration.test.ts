import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { getPgConnectionConfig } from "../../src/pg-connection-config";
import type { PrismaClient } from "../../src/prisma";
import { backfillSendEmailStepBrandKit } from "./migration";

vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

/**
 * ENG-7915 (ADR 0096): every existing Send email step gets its workspace's default brand kit, in drafts and
 * in every published version. On a database shaped like the previous release, run twice. Opt-in against an
 * isolated database, like the other migration integration tests: each run works in a schema of its own and
 * drops it.
 */
const databaseUrl = process.env.ONLINE_UPGRADE_TEST_DATABASE_URL;

// The columns the migration reads and writes, as the previous release has them.
const SCHEMA = `
  CREATE TABLE "Workspace" ("id" text PRIMARY KEY, "defaultBrandKitId" text NOT NULL);
  CREATE TABLE "Workflow" (
    "id" text PRIMARY KEY,
    "workspaceId" text NOT NULL REFERENCES "Workspace"("id"),
    "definition" jsonb NOT NULL,
    "updated_at" timestamp(3) NOT NULL DEFAULT '2026-12-01 00:00:00'
  );
  CREATE TABLE "WorkflowVersion" (
    "id" text PRIMARY KEY,
    "workspaceId" text NOT NULL REFERENCES "Workspace"("id"),
    "definition" jsonb NOT NULL
  );
`;

const email = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: "action",
  actionType: "send_email",
  config: { to: "jane@example.com", subject: "Hi", body: "<p>Hi</p>", ...extra },
});
const http = { id: "http", type: "action", actionType: "http_request", config: { url: "https://x.test" } };
const definition = (nodes: unknown) => JSON.stringify({ schemaVersion: 1, trigger: null, nodes, edges: [] });

const SEED = `
  INSERT INTO "Workspace" ("id", "defaultBrandKitId") VALUES ('ws_de', 'kit_de'), ('ws_at', 'kit_at');
  INSERT INTO "Workflow" ("id", "workspaceId", "definition") VALUES
    ('wf_two_steps', 'ws_de', '${definition([email("first"), http, email("second")])}'),
    ('wf_picked', 'ws_de', '${definition([email("picked", { brandKitId: "kit_aeg" })])}'),
    ('wf_null', 'ws_at', '${definition([email("nulled", { brandKitId: null })])}'),
    ('wf_no_email', 'ws_at', '${definition([http])}'),
    ('wf_empty', 'ws_at', '${definition([])}'),
    ('wf_no_nodes', 'ws_at', '{"schemaVersion": 1}');
  INSERT INTO "WorkflowVersion" ("id", "workspaceId", "definition") VALUES
    ('v1', 'ws_de', '${definition([email("first"), http])}'),
    ('v2', 'ws_de', '${definition([email("first", { brandKitId: "kit_aeg" }), http])}');
`;

describe.runIf(databaseUrl)("Send email step brand kit backfill against PostgreSQL", () => {
  const schema = `send_email_kit_${randomUUID().replaceAll("-", "")}`;
  const client = new Client(databaseUrl ? getPgConnectionConfig(databaseUrl) : undefined);
  let prisma: PrismaClient;

  const definitions = async (table: "Workflow" | "WorkflowVersion") =>
    Object.fromEntries(
      (
        await client.query<{ id: string; definition: { nodes?: unknown } }>(
          `SELECT "id", "definition" FROM "${table}" ORDER BY "id"`
        )
      ).rows.map(({ id, definition: stored }) => [id, stored.nodes])
    );
  const runBackfill = () =>
    prisma.$transaction((tx) => backfillSendEmailStepBrandKit.run!({ prisma, tx }), { timeout: 60_000 });

  beforeAll(async () => {
    await client.connect();
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    await client.query(SCHEMA);
    await client.query(SEED);
    const url = new URL(databaseUrl!);
    url.searchParams.set("options", `-c search_path=${schema}`);
    const [{ PrismaClient }, { createPrismaPgAdapter }] = await Promise.all([
      import("../../src/prisma"),
      import("../../src/prisma-adapter"),
    ]);
    prisma = new PrismaClient({ adapter: createPrismaPgAdapter(url.toString()).adapter });
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  });

  test("every step without a kit gets its workspace's default kit, in drafts and versions; the rest stays", async () => {
    await runBackfill();

    expect(await definitions("Workflow")).toEqual({
      wf_two_steps: [
        email("first", { brandKitId: "kit_de" }),
        http,
        email("second", { brandKitId: "kit_de" }),
      ],
      wf_picked: [email("picked", { brandKitId: "kit_aeg" })],
      wf_null: [email("nulled", { brandKitId: "kit_at" })],
      wf_no_email: [http],
      wf_empty: [],
      wf_no_nodes: undefined,
    });
    expect(await definitions("WorkflowVersion")).toEqual({
      v1: [email("first", { brandKitId: "kit_de" }), http],
      v2: [email("first", { brandKitId: "kit_aeg" }), http],
    });
    // A data backfill, not an edit: no open editor's save is refused for it.
    const { rows } = await client.query(
      `SELECT "id" FROM "Workflow" WHERE "updated_at" <> '2026-12-01 00:00:00'::timestamp(3)`
    );
    expect(rows).toEqual([]);
  });

  test("running it again changes nothing, also for a step whose kit was changed since", async () => {
    // The first run, here too, so this test holds on its own.
    await runBackfill();
    await client.query(
      `UPDATE "Workflow" SET "definition" = jsonb_set("definition", '{nodes,0,config,brandKitId}', '"kit_aeg"') WHERE "id" = 'wf_two_steps'`
    );
    await client.query(`UPDATE "Workspace" SET "defaultBrandKitId" = 'kit_new' WHERE "id" = 'ws_de'`);
    const [workflows, versions] = [await definitions("Workflow"), await definitions("WorkflowVersion")];

    await runBackfill();

    expect(await definitions("Workflow")).toEqual(workflows);
    expect(await definitions("WorkflowVersion")).toEqual(versions);
  });
});
