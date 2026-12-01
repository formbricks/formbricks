import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { AUTHZED_OUTBOX_TARGET_TYPES } from "./outbox-types";

const MIGRATIONS_DIR = new URL("../../../../packages/database/migration/", import.meta.url);

const brandKitMigration = readFileSync(
  new URL("20261201140000_brand_kit_projection/migration.sql", MIGRATIONS_DIR),
  "utf8"
);

/**
 * What the brand kit projection migration does is tested against PostgreSQL, not read from its SQL: the
 * outbox targets and grant or revocation each kit and availability write queues
 * (`modules/brand-kits/lib/authorization.integration.test.ts`), and that every other table's events keep
 * their classification with this migration's re-declared enqueue function applied last
 * (`outbox-trigger.integration.test.ts`). Only the ordering a fresh run depends on is checked here.
 */
describe("brand kit projection trigger migration (ADR-0066)", () => {
  // The kits the upgrade created are queued by the migration, so the drain in `upgrade prepare` projects
  // them; queued after the triggers exist, so a kit written meanwhile is queued by one or the other.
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
