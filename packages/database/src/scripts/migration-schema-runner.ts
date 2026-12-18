import fs from "node:fs/promises";
import path from "node:path";
import { logger } from "@formbricks/logger";
import { loggableError } from "@formbricks/logger/loggable-error";
import { runPrismaCli } from "../prisma-cli-tls";
import { failureSummary } from "./failure-summary";
import {
  MIGRATIONS_DIR,
  PRISMA_CONFIG_PATH,
  PRISMA_MIGRATIONS_DIR,
  REPO_ROOT_DIR,
  resolvePrismaBin,
} from "./migration-files";
import { requireMigrationDatabaseUrl } from "./migration-runtime";
import { type RunnableMigration } from "./migration-types";

// Applies a contiguous run of schema migrations with a single
// `prisma migrate deploy` call. `prisma migrate deploy` scans the whole
// migrations directory, applies every pending migration in timestamp order and
// skips ones already recorded in `_prisma_migrations`, so one call per batch is
// equivalent to (but far cheaper than) one call per migration.
export const runSchemaMigrationBatch = async (
  batch: RunnableMigration[],
  appliedSchemaMigrations: Set<string>
): Promise<void> => {
  if (batch.length === 0) {
    return;
  }

  const batchNames = batch.map((migration) => migration.name);
  logger.info(`Running schema migration batch (${batch.length.toString()}): ${batchNames.join(", ")}`);

  try {
    const sourceDirs = await fs.readdir(MIGRATIONS_DIR);

    // Always copy every folder in the batch into the scratch migrations dir —
    // even the already-applied ones. A later batch's `migrate deploy` runs
    // against this accumulated directory, and Prisma treats a migration recorded
    // in `_prisma_migrations` but missing from the directory as a divergence
    // error. So the directory must always mirror the applied history.
    for (const migration of batch) {
      const migrationToCopy = sourceDirs.find((dir) => dir.includes(migration.name));

      if (!migrationToCopy) {
        logger.error(`Schema migration not found: ${migration.name}`);
        return;
      }

      const sourcePath = path.join(MIGRATIONS_DIR, migrationToCopy);
      const destPath = path.join(PRISMA_MIGRATIONS_DIR, migrationToCopy);
      await fs.cp(sourcePath, destPath, { recursive: true });
    }

    // If every migration in this batch is already applied there is nothing to
    // deploy — the copy above is enough to keep the directory consistent for
    // later batches. This keeps steady-state runs (e.g. a fully-migrated
    // production container restart) from spawning the Prisma CLI at all.
    const allApplied = batch.every((migration) => appliedSchemaMigrations.has(migration.name));

    if (allApplied) {
      logger.info(`Schema migration batch already applied; copied ${batch.length.toString()} migration(s)`);
      return;
    }

    // Run Prisma migrate. Throws when migrate deploy fails.
    // We pin DATABASE_URL on the child env to the same URL the in-process
    // PrismaClient resolved above. prisma.config.ts always reads
    // env("DATABASE_URL"), so this is how MIGRATE_DATABASE_URL reaches the
    // subprocess without leaking into the parent's env. The URL's libpq TLS
    // settings are translated first: the CLI ignores verify-ca/verify-full.
    const prismaBin = await resolvePrismaBin();
    await runPrismaCli(prismaBin, ["migrate", "deploy", "--config", PRISMA_CONFIG_PATH], {
      cwd: REPO_ROOT_DIR,
      databaseUrl: requireMigrationDatabaseUrl(),
    });
    logger.info(`Successfully applied schema migration batch (${batch.length.toString()})`);
  } catch (err) {
    logger.error(
      loggableError(err),
      failureSummary(`Schema migration batch failed: ${batchNames.join(", ")}`, err)
    );
    throw err;
  }
};
