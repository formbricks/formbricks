import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { AUTHZED_OUTBOX_TARGET_TYPES } from "./outbox-types";

const MIGRATIONS_DIR = new URL("../../../../packages/database/migration/", import.meta.url);

const readMigration = (name: string): string =>
  readFileSync(new URL(`${name}/migration.sql`, MIGRATIONS_DIR), "utf8");

const previousMigration = readMigration("20261126120000_add_dashboard_page_team_limited");
const brandKitMigration = readMigration("20261201140000_brand_kit_projection");

const functionBody = (sql: string, name: string): string => {
  const match = new RegExp(`CREATE OR REPLACE FUNCTION ${name}\\([\\s\\S]*?\\$\\$ LANGUAGE \\w+`).exec(sql);
  if (!match) throw new Error(`function ${name} not found`);
  return match[0];
};

const withoutComments = (sql: string): string => sql.replace(/^[ \t]*--[^\n]*\n/gm, "");

/** The DELETE branch of the enqueue function's revocation classification. */
const DELETE_CASE = /WHEN TG_OP = 'DELETE' THEN CASE[\s\S]*?\n {4}END\n/;

describe("brand kit projection trigger migration (ADR-0066)", () => {
  // The enqueue function is re-declared whole; only its DELETE classification may change, or every
  // other trigger's events would be silently reclassified.
  test("re-declares the enqueue function with only its DELETE classification changed", () => {
    const strip = (sql: string) =>
      withoutComments(functionBody(sql, "enqueue_authzed_projection")).replace(DELETE_CASE, "<delete>");
    expect(strip(brandKitMigration)).toBe(strip(previousMigration));
    expect(brandKitMigration).not.toContain("FUNCTION authzed_projection_is_grant");
  });

  test("keeps the earlier DELETE classifications and adds the brand kit ones", () => {
    const deleteCase = withoutComments(
      DELETE_CASE.exec(functionBody(brandKitMigration, "enqueue_authzed_projection"))?.[0] ?? ""
    );
    const previousDeleteCase = withoutComments(
      DELETE_CASE.exec(functionBody(previousMigration, "enqueue_authzed_projection"))?.[0] ?? ""
    );
    // A deleted kit is hygiene, like a dashboard.
    expect(deleteCase).toContain(
      "WHEN TG_TABLE_NAME IN ('Survey', 'Dashboard', 'DashboardPage', 'BrandKit') THEN false"
    );
    // Removing a selected workspace narrows while the kit is still limited to selected workspaces.
    expect(deleteCase).toContain(`WHEN TG_TABLE_NAME = 'BrandKitWorkspace' THEN
        EXISTS (
          SELECT 1 FROM "BrandKit"
          WHERE id = source ->> 'brandKitId' AND "availability" = 'workspaces'
        )`);
    expect(
      deleteCase
        .replace("'DashboardPage', 'BrandKit')", "'DashboardPage')")
        .replace(/ {6}WHEN TG_TABLE_NAME = 'BrandKitWorkspace' THEN\n[\s\S]*?\n {8}\)\n/, "")
    ).toBe(previousDeleteCase);
  });

  test("watches exactly the facts the brand kit projector reads", () => {
    expect(brandKitMigration).toContain(`AFTER INSERT OR DELETE ON "BrandKit"
FOR EACH ROW EXECUTE FUNCTION enqueue_authzed_projection('brand_kit', 'id', '');`);
    expect(brandKitMigration).toContain(`AFTER UPDATE OF "organizationId", "availability" ON "BrandKit"`);
    expect(brandKitMigration).toContain(
      `AFTER INSERT OR DELETE OR UPDATE OF "brandKitId", "workspaceId" ON "BrandKitWorkspace"
FOR EACH ROW EXECUTE FUNCTION enqueue_authzed_projection('brand_kit', 'brandKitId', '');`
    );
    expect(brandKitMigration.match(/CREATE TRIGGER/g)).toHaveLength(3);
  });

  // The kits the upgrade created are queued by the migration, so the drain in `upgrade prepare` projects them.
  test("queues every existing kit for delivery, after the triggers exist", () => {
    const queue = brandKitMigration.indexOf(
      `SELECT gen_random_uuid()::text, 'brand_kit', "id", false, NOW() FROM "BrandKit";`
    );
    expect(queue).toBeGreaterThan(brandKitMigration.lastIndexOf("CREATE TRIGGER"));
  });

  test("ships the outbox target type its triggers write", () => {
    expect(AUTHZED_OUTBOX_TARGET_TYPES).toContain("brand_kit");
  });
});
