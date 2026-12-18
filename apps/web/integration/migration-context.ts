import { prisma } from "@formbricks/database";
import type { DataMigrationContext } from "../../../packages/database/src/scripts/migration-types";

/**
 * The harness client typed as the client a data migration receives. Both are the same Prisma client
 * at runtime, but a migration imports the database package's source while the app imports its build,
 * so TypeScript sees two unrelated `PrismaClient` declarations.
 */
export const migrationPrisma = prisma as unknown as DataMigrationContext["prisma"];

/** What the migration runner passes to `run`; the autocommit client stands in for its transaction. */
export const migrationContext: DataMigrationContext = { prisma: migrationPrisma, tx: migrationPrisma };
