import fs from "node:fs/promises";
import path from "node:path";
import { logger } from "@formbricks/logger";
import { loggableError } from "@formbricks/logger/loggable-error";
import { Prisma } from "../prisma";
import { assertPrismaCliTlsSupported } from "../prisma-cli-tls";
import { runDataMigration } from "./migration-data-runner";
import { MIGRATIONS_DIR, PRISMA_MIGRATIONS_DIR, isBuilt, loadMigrations } from "./migration-files";
import { type MigrationRunPhase, shouldRunMigration } from "./migration-phases";
import { migrationDatabaseUrl, prisma, requireMigrationDatabaseUrl } from "./migration-runtime";
import { runSchemaMigrationBatch } from "./migration-schema-runner";
import { type RunnableMigration } from "./migration-types";
import { ensureOnlineIndexes } from "./online-indexes";

// Postgres error codes that mean "this database has never been migrated": the
// database itself doesn't exist yet (`3D000`, when `migrate deploy` will create
// it), or it exists but the `_prisma_migrations` table hasn't been created yet
// (`42P01`). The startup lookups below run BEFORE the first `migrate deploy`, so
// on a truly fresh target they hit one of these — we treat both as "nothing
// applied". Depending on the Prisma driver adapter the code surfaces in
// different places: directly on the error's `code` (raw pg), nested under
// `meta.driverAdapterError.cause` (Prisma wraps it as a generic `P2010`), or —
// as a last resort — in the message. We check all three so a fresh DB is
// reliably recognised.
const PG_UNDEFINED_TABLE = "42P01";

const PG_INVALID_CATALOG_NAME = "3D000";

const FRESH_DATABASE_PG_CODES = [PG_UNDEFINED_TABLE, PG_INVALID_CATALOG_NAME];

const FRESH_DATABASE_ADAPTER_KINDS = ["TableDoesNotExist", "DatabaseDoesNotExist"];

const isFreshDatabaseError = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const err = error as {
    code?: unknown;
    meta?: { driverAdapterError?: { cause?: { originalCode?: unknown; kind?: unknown } } };
    message?: unknown;
  };

  if (typeof err.code === "string" && FRESH_DATABASE_PG_CODES.includes(err.code)) {
    return true;
  }

  const cause = err.meta?.driverAdapterError?.cause;
  if (
    (typeof cause?.originalCode === "string" && FRESH_DATABASE_PG_CODES.includes(cause.originalCode)) ||
    (typeof cause?.kind === "string" && FRESH_DATABASE_ADAPTER_KINDS.includes(cause.kind))
  ) {
    return true;
  }

  const message = err.message;
  return typeof message === "string" && FRESH_DATABASE_PG_CODES.some((code) => message.includes(code));
};

// Load the set of schema migrations already recorded as fully applied in
// `_prisma_migrations`. We only ever read this once, before running anything:
// `prisma migrate deploy` is idempotent, so a migration missing from this
// snapshot simply gets (re)deployed, and re-applying an already-applied folder
// is a no-op. The `finished_at IS NOT NULL` predicate excludes failed/partial
// migrations so their batch is redeployed rather than silently skipped.
const loadAppliedSchemaMigrations = async (): Promise<Set<string>> => {
  try {
    const rows: { migration_name: string }[] = await prisma.$queryRaw`
      SELECT migration_name
      FROM _prisma_migrations
      WHERE finished_at IS NOT NULL
    `;
    return new Set(rows.map((row) => row.migration_name));
  } catch (error: unknown) {
    // Fresh database: the DB doesn't exist yet, or exists without a
    // `_prisma_migrations` table. Treat as "nothing applied" and let the first
    // `migrate deploy` create the database/table. Any other error is a real
    // fault (e.g. connectivity) and must not be swallowed — otherwise we'd
    // misread it as an empty DB and needlessly redeploy every migration.
    if (isFreshDatabaseError(error)) {
      return new Set<string>();
    }

    logger.error(loggableError(error), "Failed to load applied schema migrations");
    throw error;
  }
};

// Count data migrations already recorded in the DataMigration table. Returns 0
// when the database or the table doesn't exist yet (fresh DB — the table is
// created by a schema migration). Used to decide whether the fresh-database
// fast path applies.
const countRecordedDataMigrations = async (): Promise<number> => {
  try {
    const rows: { count: bigint }[] =
      await prisma.$queryRaw`SELECT COUNT(*)::bigint AS count FROM "DataMigration"`;
    return Number(rows[0]?.count ?? 0n);
  } catch (error: unknown) {
    if (isFreshDatabaseError(error)) {
      return 0;
    }

    logger.error(loggableError(error), "Failed to count recorded data migrations");
    throw error;
  }
};

// Record data migrations as applied WITHOUT running them. On a fresh database
// there is no data to transform, so every data migration is a no-op; several
// older ones also reference columns/tables dropped by later schema migrations,
// so they cannot even execute against the final schema. Baselining writes the
// exact end-state a successful `runDataMigration` leaves (status 'applied' +
// finished_at), so a later normal run sees them applied and skips. This is a
// single atomic INSERT: it commits all rows or none, so an interrupted fast
// path is safely resumed by the trigger in `runMigrations`.
const baselineDataMigrations = async (dataMigrations: RunnableMigration[]): Promise<void> => {
  if (dataMigrations.length === 0) {
    return;
  }

  const finishedAt = new Date();
  const rows = dataMigrations.map(
    (migration) => Prisma.sql`(${migration.id}, ${migration.name}, 'applied', ${finishedAt})`
  );

  await prisma.$executeRaw`
    INSERT INTO "DataMigration" ("id", "name", "status", "finished_at")
    VALUES ${Prisma.join(rows)}
    ON CONFLICT ("id") DO NOTHING
  `;

  logger.info(
    `Baselined ${dataMigrations.length.toString()} data migration(s) as applied without running them`
  );
};

const runMigrations = async (migrations: RunnableMigration[]): Promise<void> => {
  logger.info(`Starting migrations: ${migrations.length.toString()} to run`);
  const startTime = Date.now();

  // packages/database/migration is the source of truth (checked in). We copy
  // each schema migration into packages/database/.prisma-migrations on demand for
  // `prisma migrate deploy`, then wipe between runs so stale or experimental
  // migrations from a previous local invocation can't influence this one.
  // Empty it in place: under a read-only root filesystem the directory is a volume mount point, which
  // cannot itself be removed.
  await fs.mkdir(PRISMA_MIGRATIONS_DIR, { recursive: true });
  const staleEntries = await fs.readdir(PRISMA_MIGRATIONS_DIR);
  await Promise.all(
    staleEntries.map((entry) =>
      fs.rm(path.join(PRISMA_MIGRATIONS_DIR, entry), { recursive: true, force: true })
    )
  );

  const appliedSchemaMigrations = await loadAppliedSchemaMigrations();

  const schemaMigrations = migrations.filter((migration) => migration.type === "schema");
  const dataMigrations = migrations.filter((migration) => migration.type === "data");

  // Fresh-database fast path. On a brand-new DB there is no data, so every data
  // migration is a guaranteed no-op — apply the ENTIRE schema history in a
  // single `migrate deploy` and baseline the data migrations without running
  // them, instead of interleaving (which needs one deploy per contiguous schema
  // segment). It triggers when no data migration has been recorded yet AND
  // either the DB is untouched (no schema applied) or the full schema is already
  // present. The second case makes the path resume-safe: if a previous fast run
  // was interrupted between the schema deploy and the (atomic) baseline INSERT,
  // this re-runs it — the deploy is a no-op and the baseline is idempotent —
  // rather than falling through to the interleaved path, which would try to run
  // data migrations against the final schema (some reference dropped columns and
  // would fail). A normal partial upgrade always has recorded data migrations,
  // so it never matches. Invariant: data migrations must be no-ops on an empty
  // DB (see README) — seed essential data via the seed script, not a migration.
  if (dataMigrations.length > 0) {
    const recordedDataMigrations = await countRecordedDataMigrations();
    const allSchemaApplied = schemaMigrations.every((migration) =>
      appliedSchemaMigrations.has(migration.name)
    );

    if (recordedDataMigrations === 0 && (appliedSchemaMigrations.size === 0 || allSchemaApplied)) {
      logger.info(
        `Fresh database detected: applying ${schemaMigrations.length.toString()} schema migrations in a single batch and baselining ${dataMigrations.length.toString()} data migrations without running them`
      );

      // Applies all pending schema migrations in one `migrate deploy` (also
      // creates the DataMigration table the baseline writes to). On resume,
      // every schema migration is already applied so this is copy-only.
      await runSchemaMigrationBatch(schemaMigrations, appliedSchemaMigrations);
      await baselineDataMigrations(dataMigrations);

      const endTime = Date.now();
      logger.info(`All migrations completed in ${((endTime - startTime) / 1000).toFixed(2)}s`);
      return;
    }
  }

  // Data and schema migrations are interleaved by timestamp and must run in
  // that exact order. But `prisma migrate deploy` applies every pending
  // migration in the migrations directory in one shot, so we can collapse a
  // run of *consecutive* schema migrations into a single deploy call instead of
  // spawning the Prisma CLI once per migration (which dominated runtime on
  // empty DBs). We flush the accumulated schema batch right before each data
  // migration — and once more at the end — which preserves ordering exactly:
  // consecutive schema migrations are, by definition, not separated by a data
  // migration, so batching them cannot reorder anything.
  let schemaBatch: RunnableMigration[] = [];

  const flushSchemaBatch = async (): Promise<void> => {
    if (schemaBatch.length === 0) {
      return;
    }

    await runSchemaMigrationBatch(schemaBatch, appliedSchemaMigrations);
    schemaBatch = [];
  };

  for (const migration of migrations) {
    if (migration.type === "schema") {
      schemaBatch.push(migration);
    } else {
      await flushSchemaBatch();
      await runDataMigration(migration);
    }
  }

  await flushSchemaBatch();

  const endTime = Date.now();
  logger.info(`All migrations completed in ${((endTime - startTime) / 1000).toFixed(2)}s`);
};

export async function applyMigrations(phase: MigrationRunPhase = "maintenance"): Promise<void> {
  try {
    assertPrismaCliTlsSupported(requireMigrationDatabaseUrl());
    const allMigrations = await loadMigrations();
    logger.info(
      `Loaded ${allMigrations.length.toString()} migrations from ${MIGRATIONS_DIR} (source: ${
        isBuilt ? "dist" : "src"
      })`
    );
    await runMigrations(allMigrations.filter((migration) => shouldRunMigration(migration.name, phase)));
    if (!migrationDatabaseUrl) throw new Error("A migration database URL is required");
    await ensureOnlineIndexes(migrationDatabaseUrl);
  } finally {
    await prisma.$disconnect();
  }
}

export {
  type DataMigrationContext,
  type AutocommitDataMigrationContext,
  type MigrationScript,
  type AutocommitDataMigrationScript,
  type RunnableMigration,
} from "./migration-types";

export { runDataMigration } from "./migration-data-runner";
