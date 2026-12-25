import {
  SCHEMA_6_2,
  SEED,
  availableIn,
  client,
  databaseUrl,
  kitOfWorkspace,
  organizationDefault,
  rows,
  schema,
} from "./__mocks__/migration-integration-setup";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createBrandKits } from "../20261201130001_create_brand_kits/migration";
import { getPgConnectionConfig } from "../../src/pg-connection-config";
import type { PrismaClient } from "../../src/prisma";
import { backfillSurveyBrandKits } from "./migration";

const migrationDir = path.resolve(__dirname, "..");
const readSql = (name: string) => readFile(path.join(migrationDir, name, "migration.sql"), "utf8");

describe.runIf(databaseUrl)("brand kit upgrade against PostgreSQL", () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    await client.connect();
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    await client.query(SCHEMA_6_2);
    await client.query(SEED);
    const url = new URL(databaseUrl!);
    url.searchParams.set("options", `-c search_path=${schema}`);
    const [{ PrismaClient }, { createPrismaPgAdapter }] = await Promise.all([
      import("../../src/prisma"),
      import("../../src/prisma-adapter"),
    ]);
    prisma = new PrismaClient({ adapter: createPrismaPgAdapter(url.toString()).adapter });

    // The whole upgrade, as `migration.integration.test.ts` checks it step by step.
    await client.query(await readSql("20261201130000_add_brand_kits"));
    await prisma.$transaction((tx) => createBrandKits.run!({ prisma, tx }), { timeout: 60_000 });
    await backfillSurveyBrandKits.run({ prisma, signal: new AbortController().signal });
    await client.query(await readSql("20261201130003_require_brand_kits"));
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  });

  test("a kit in use cannot be deleted", async () => {
    const kit = await kitOfWorkspace("ws_themed");
    await expect(client.query(`DELETE FROM "BrandKit" WHERE "id" = $1`, [kit.id])).rejects.toThrow(
      /foreign key/
    );
  });

  test("a new workspace gets the Organization default kit and is added to its availability", async () => {
    const kitId = await organizationDefault("org_single");
    await client.query(
      `INSERT INTO "Workspace" ("id", "name", "organizationId") VALUES ('ws_new_single', 'Second', 'org_single')`
    );

    expect((await kitOfWorkspace("ws_new_single")).id).toBe(kitId);
    expect(await availableIn(kitId!)).toEqual(["ws_new_single", "ws_plain"]);
  });

  test("a new workspace in an organization without a default kit gets a fresh kit with the default styling", async () => {
    // The upgrade gave it one; an organization without one is the case under test.
    await client.query(`UPDATE "Organization" SET "defaultBrandKitId" = NULL WHERE "id" = 'org_multi'`);
    await client.query(
      `INSERT INTO "Workspace" ("id", "name", "organizationId") VALUES ('ws_new_multi', 'Norway', 'org_multi')`
    );
    // Named after the workspace, with a suffix when a kit already has the name.
    await client.query(`UPDATE "BrandKit" SET "name" = 'Denmark' WHERE "id" = $1`, [
      (await kitOfWorkspace("ws_locked")).id,
    ]);
    await client.query(
      `INSERT INTO "Workspace" ("id", "name", "organizationId") VALUES ('ws_new_clash', 'Denmark', 'org_multi')`
    );

    const fresh = await kitOfWorkspace("ws_new_multi");
    expect(fresh.id).toMatch(/^[0-9a-z]{25}$/);
    expect(fresh).toMatchObject({
      name: "Norway",
      organizationId: "org_multi",
      styling: { allowStyleOverwrite: true, pageFont: true },
      logo: null,
      customCss: null,
      faviconUrl: "https://cdn.example.com/favicon.ico",
      availability: "workspaces",
    });
    expect(await availableIn(fresh.id)).toEqual(["ws_new_multi"]);
    expect((await kitOfWorkspace("ws_new_clash")).name).toBe("Denmark (2)");
    expect(await organizationDefault("org_multi")).toBeNull();
  });

  test("the trigger guards apply twice", async () => {
    const sql = await readSql("20261201150000_brand_kit_trigger_guards");
    await client.query(sql);
    await client.query(sql);

    // Resolved through the test schema's own table, so a same-named table in another schema can't match.
    const triggers = await client.query<{ tgname: string }>(
      `SELECT t."tgname" FROM pg_trigger t
       WHERE t."tgrelid" = format('%I.%I', $1::TEXT, 'BrandKitWorkspace')::regclass
         AND t."tgname" = 'brand_kit_workspace_same_organization'`,
      [schema]
    );
    expect(triggers.rows).toEqual([{ tgname: "brand_kit_workspace_same_organization" }]);
  });

  test("the retained files table applies twice and refuses a file of an unknown kit", async () => {
    const sql = await readSql("20261201160000_brand_kit_retained_files");
    await client.query(sql);
    await client.query(sql);

    const kit = (await kitOfWorkspace("ws_themed")).id;
    await client.query(
      `INSERT INTO "BrandKitRetainedFile" ("storageKey", "brandKitId") VALUES ('ws_gone/public/logo.png', $1)`,
      [kit]
    );
    await expect(
      client.query(
        `INSERT INTO "BrandKitRetainedFile" ("storageKey", "brandKitId") VALUES ('ws_gone/public/logo.png', 'missing')`
      )
    ).rejects.toThrow(/foreign key/);
    await client.query(`DELETE FROM "BrandKitRetainedFile" WHERE "brandKitId" = $1`, [kit]);
  });

  test("a selected workspace of another organization is refused", async () => {
    const kit = (await kitOfWorkspace("ws_themed")).id;
    await expect(
      client.query(`INSERT INTO "BrandKitWorkspace" ("brandKitId", "workspaceId") VALUES ($1, 'ws_plain')`, [
        kit,
      ])
    ).rejects.toThrow(/different organizations/);
    expect(await availableIn(kit)).toEqual(["ws_themed"]);
  });

  // The default kit is read and locked before the insert, so a narrowing that removes the kit from the
  // workspace after moving the default elsewhere can't let the survey commit with it.
  test("a new survey waits for a narrowing of its default kit, then takes the default that replaced it", async () => {
    const narrowed = (await kitOfWorkspace("ws_locked")).id;
    const replacement = (await kitOfWorkspace("ws_themed")).id;
    const narrowing = new Client(getPgConnectionConfig(databaseUrl!));
    await narrowing.connect();
    try {
      await narrowing.query(`SET search_path TO "${schema}"`);
      await narrowing.query("BEGIN");
      await narrowing.query(`SELECT 1 FROM "BrandKit" WHERE "id" = $1 FOR UPDATE`, [narrowed]);
      await narrowing.query(
        `INSERT INTO "BrandKitWorkspace" ("brandKitId", "workspaceId") VALUES ($1, 'ws_locked')`,
        [replacement]
      );
      await narrowing.query(`UPDATE "Workspace" SET "defaultBrandKitId" = $1 WHERE "id" = 'ws_locked'`, [
        replacement,
      ]);
      await narrowing.query(`DELETE FROM "BrandKitWorkspace" WHERE "brandKitId" = $1`, [narrowed]);

      const [{ pid }] = await rows<{ pid: number }>(`SELECT pg_backend_pid() AS "pid"`);
      const insert = client.query(
        `INSERT INTO "Survey" ("id", "workspaceId") VALUES ('s_waits', 'ws_locked')`
      );
      // Bounded wait for the insert to be blocked on a lock before the narrowing commits.
      const deadline = Date.now() + 10_000;
      for (;;) {
        // On the narrowing's connection: the test's own one is busy with the insert.
        const { rows: waitRows } = await narrowing.query<{ waiting: boolean }>(
          `SELECT wait_event_type = 'Lock' AS "waiting" FROM pg_stat_activity WHERE pid = $1`,
          [pid]
        );
        if (waitRows.some((row) => row.waiting)) break;
        if (Date.now() > deadline) throw new Error("the survey insert never waited for the kit lock");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await narrowing.query("COMMIT");
      await insert;
    } finally {
      await narrowing.query("ROLLBACK").catch(() => undefined);
      await narrowing.end();
    }

    const [survey] = await rows<{ brandKitId: string }>(
      `SELECT "brandKitId" FROM "Survey" WHERE "id" = 's_waits'`
    );
    expect(survey.brandKitId).toBe(replacement);
  });

  test("a new survey starts with its workspace's default kit", async () => {
    await client.query(`INSERT INTO "Survey" ("id", "workspaceId") VALUES ('s_new', 'ws_locked')`);
    const [survey] = await rows<{ brandKitId: string }>(
      `SELECT "brandKitId" FROM "Survey" WHERE "id" = 's_new'`
    );

    expect(survey.brandKitId).toBe((await kitOfWorkspace("ws_locked")).id);
  });

  test("a survey given a kit keeps it", async () => {
    const other = (await kitOfWorkspace("ws_themed")).id;
    await client.query(
      `INSERT INTO "Survey" ("id", "workspaceId", "brandKitId") VALUES ('s_kit', 'ws_locked', $1)`,
      [other]
    );
    const [survey] = await rows<{ brandKitId: string }>(
      `SELECT "brandKitId" FROM "Survey" WHERE "id" = 's_kit'`
    );

    expect(survey.brandKitId).toBe(other);
  });

  test("deleting an organization deletes its kits with its workspaces and surveys", async () => {
    await client.query(`DELETE FROM "Organization" WHERE "id" = 'org_single'`);

    expect(await rows(`SELECT 1 FROM "BrandKit" WHERE "organizationId" = 'org_single'`)).toHaveLength(0);
  });
});
