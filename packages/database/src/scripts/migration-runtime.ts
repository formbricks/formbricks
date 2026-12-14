import { PrismaClient } from "../prisma";
import { createPrismaPgAdapter } from "../prisma-adapter";

// MIGRATE_DATABASE_URL is scoped to this migration runner. prisma.config.ts
// always reads DATABASE_URL so normal Prisma CLI commands (generate, format,
// db push from a developer shell) do not unexpectedly target the elevated-
// privilege migration database. When this runner spawns `prisma migrate
// deploy` below, we explicitly inject the resolved URL into the child env so
// the subprocess's prisma.config.ts resolves to the same database.
const getMigrationDatabaseUrl = (): string | undefined => {
  const migrateDatabaseUrl = process.env.MIGRATE_DATABASE_URL;
  return migrateDatabaseUrl !== undefined && migrateDatabaseUrl.trim() !== ""
    ? migrateDatabaseUrl
    : process.env.DATABASE_URL;
};

export const migrationDatabaseUrl = getMigrationDatabaseUrl();

export const requireMigrationDatabaseUrl = (): string => {
  if (!migrationDatabaseUrl) throw new Error("DATABASE_URL or MIGRATE_DATABASE_URL is required");
  return migrationDatabaseUrl;
};

export const prisma = new PrismaClient({ adapter: createPrismaPgAdapter(migrationDatabaseUrl).adapter });

export const TRANSACTION_TIMEOUT = 30 * 60 * 1000;
