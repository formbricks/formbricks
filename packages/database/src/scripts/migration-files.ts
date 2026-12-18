import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { logger } from "@formbricks/logger";
import { type RunnableMigration } from "./migration-types";

const __filename = fileURLToPath(import.meta.url);

const __dirname = path.dirname(__filename);

// 30 minutes

// Determine if we're running from built or source code
export const isBuilt = __filename.split(path.sep).includes("dist");

export const MIGRATIONS_DIR = isBuilt
  ? path.resolve(__dirname, "../migration") // From dist/scripts to dist/migration
  : path.resolve(__dirname, "../../migration");

// From src/scripts to migration
export const PRISMA_MIGRATIONS_DIR = path.resolve(__dirname, "../../.prisma-migrations");

const DATABASE_PACKAGE_DIR = path.resolve(__dirname, "../..");

export const REPO_ROOT_DIR = path.resolve(DATABASE_PACKAGE_DIR, "../..");

export const PRISMA_CONFIG_PATH = path.join(DATABASE_PACKAGE_DIR, "prisma.config.ts");

const LOCAL_PRISMA_CLI = path.join(REPO_ROOT_DIR, "node_modules", "prisma", "build", "index.js");

// The command that starts the Prisma CLI, and the arguments that come before the CLI's own. The installed
// CLI is started as a script of the Node this runs on, never through node_modules/.bin: the app image has no
// shell and no /usr/bin/env (ENG-7336), so neither a shim nor the script's `#!/usr/bin/env node` line can
// start there. Falls back to a `prisma` on PATH for runtimes where it is installed globally.
export const resolvePrismaCommand = async (): Promise<{ command: string; baseArgs: string[] }> => {
  try {
    await fs.access(LOCAL_PRISMA_CLI);
    return { command: process.execPath, baseArgs: [LOCAL_PRISMA_CLI] };
  } catch {
    return { command: "prisma", baseArgs: [] };
  }
};

/** Adds a migration name to its type's set, or to the duplicates when the set already has it. */
const recordMigrationName = (names: Set<string>, duplicates: string[], migrationName: string): void => {
  if (names.has(migrationName)) {
    duplicates.push(migrationName);
  } else {
    names.add(migrationName);
  }
};

/** The data migration scripts (`type: "data"`) a migration module exports. */
const importDataMigrations = async (modulePath: string): Promise<RunnableMigration[]> => {
  const mod = (await import(modulePath)) as Record<string, RunnableMigration | undefined>;
  const migrations: RunnableMigration[] = [];

  // Check each export in the module for a DataMigrationScript (type: "data")
  for (const key of Object.keys(mod)) {
    const exportedValue = mod[key];
    if (exportedValue && typeof exportedValue === "object" && exportedValue.type === "data") {
      migrations.push(exportedValue);
    }
  }
  return migrations;
};

/** If any duplicate migration names are found for the same type, throw an error. */
const assertNoDuplicateMigrations = (
  duplicateSchemaMigrations: string[],
  duplicateDataMigrations: string[]
): void => {
  if (duplicateSchemaMigrations.length === 0 && duplicateDataMigrations.length === 0) return;

  const errorParts: string[] = [];
  if (duplicateSchemaMigrations.length > 0) {
    errorParts.push(`Schema migrations: ${duplicateSchemaMigrations.join(", ")}`);
  }
  if (duplicateDataMigrations.length > 0) {
    errorParts.push(`Data migrations: ${duplicateDataMigrations.join(", ")}`);
  }

  throw new Error(
    `Duplicate migration names found for the same type: ${errorParts.join(" | ")}. Please make sure each migration has a unique name within its type.`
  );
};

export const loadMigrations = async (): Promise<RunnableMigration[]> => {
  const migrations: RunnableMigration[] = [];

  const entries = await fs.readdir(MIGRATIONS_DIR, { withFileTypes: true });

  // Filter only directories (each migration is in a directory)
  const migrationDirs = entries
    .filter((dirent) => dirent.isDirectory())
    .map((d) => d.name)
    .sort((left, right) => {
      if (left < right) return -1;
      return left > right ? 1 : 0;
    }); // Timestamped directory names use a stable code-point order.

  // Separate sets for schema and data migrations
  const schemaMigrationNames = new Set<string>();
  const dataMigrationNames = new Set<string>();

  // To keep track of duplicates for error reporting
  const duplicateSchemaMigrations: string[] = [];
  const duplicateDataMigrations: string[] = [];

  for (const dirName of migrationDirs) {
    const migrationPath = path.join(MIGRATIONS_DIR, dirName);
    const files = await fs.readdir(migrationPath);

    const hasSchemaMigration = files.includes("migration.sql");
    // Check for the appropriate data migration file extension based on build status
    const dataMigrationFileName = isBuilt ? "migration.js" : "migration.ts";
    const hasDataMigration = files.includes(dataMigrationFileName);

    if (hasSchemaMigration && hasDataMigration) {
      throw new Error(
        `Migration directory ${dirName} has both migration.sql and ${dataMigrationFileName}. This should not happen.`
      );
    }

    // Extract the migration name (underscored part after timestamp)
    const migrationNameMatch = /^\d+_(?<migrationName>.+)$/.exec(dirName);
    if (!migrationNameMatch?.groups?.migrationName) {
      throw new Error(`Invalid migration directory name format: ${dirName}`);
    }

    const { migrationName } = migrationNameMatch.groups;

    if (hasSchemaMigration) {
      // It's a schema migration
      recordMigrationName(schemaMigrationNames, duplicateSchemaMigrations, migrationName);

      // It's a schema migration
      // We just create an object with type: "schema" and name: dirName
      migrations.push({
        type: "schema",
        name: dirName,
      });
    } else if (hasDataMigration) {
      // Check for duplicates among data migrations
      recordMigrationName(dataMigrationNames, duplicateDataMigrations, migrationName);

      // It's a data migration, dynamically import and extract the scripts
      // Use .js extension when running from built code, .ts when running from source
      for (const migration of await importDataMigrations(path.join(migrationPath, dataMigrationFileName))) {
        migrations.push(migration);
      }
    } else {
      logger.warn(
        `Migration directory ${dirName} doesn't have migration.sql or ${dataMigrationFileName}. Skipping...`
      );
    }
  }

  assertNoDuplicateMigrations(duplicateSchemaMigrations, duplicateDataMigrations);

  return migrations;
};
