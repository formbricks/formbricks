import { createHash } from "node:crypto";
import { logger } from "@formbricks/logger";
import { loggableError } from "@formbricks/logger/loggable-error";
import { PrismaClient } from "../prisma";
import { type AdvisoryLockSession, openAdvisoryLockSession } from "./advisory-lock-session";
import {
  TRANSACTION_TIMEOUT,
  migrationDatabaseUrl,
  prisma,
  requireMigrationDatabaseUrl,
} from "./migration-runtime";
import { type AutocommitDataMigrationScript, type RunnableMigration } from "./migration-types";

const pendingMigrationError = (migration: RunnableMigration): Error => {
  logger.info(`Data migration ${migration.name} is pending.`);
  logger.info("Either there is another migration which is currently running or this is an error.");
  logger.info("If you are sure that there is no migration running, you need to manually resolve the issue.");

  return new Error("Migration is pending. Please resolve the issue manually.");
};

type DataMigrationStatus = "pending" | "applied" | "failed";

const readDataMigrationStatus = async (
  client: Pick<PrismaClient, "$queryRaw">,
  migrationId: string | undefined
): Promise<DataMigrationStatus | undefined> => {
  const rows: { status: DataMigrationStatus }[] | undefined = await client.$queryRaw`
    SELECT status FROM "DataMigration"
    WHERE id = ${migrationId}
  `;
  return rows?.[0]?.status;
};

// Keys the per-migration advisory locks; distinct from the online upgrade coordinator's namespace.
const DATA_MIGRATION_LOCK_NAMESPACE = 16212026;

const LOCK_WAIT_INTERVAL_MS = 5_000;

// Returns null while another runner holds the lock.
const tryDataMigrationLock = async (
  migration: AutocommitDataMigrationScript
): Promise<AdvisoryLockSession | null> => {
  if (!migrationDatabaseUrl) throw new Error("A migration database URL is required");
  const heldElsewhereError = `Data migration ${migration.name} is running in another process.`;

  try {
    return await openAdvisoryLockSession(migrationDatabaseUrl, {
      namespace: DATA_MIGRATION_LOCK_NAMESPACE,
      id: createHash("sha256").update(migration.id).digest().readInt32BE(0),
      heldElsewhereError,
      lostError: `Data migration ${migration.name} lost its lock.`,
    });
  } catch (error) {
    if (error instanceof Error && error.message === heldElsewhereError) return null;
    throw error;
  }
};

// Waits for a runner that holds the lock, the way the default path waits on that runner's row lock, and for
// the same 30 minutes at most. Returns null once that runner has finished the migration.
const waitForDataMigrationLock = async (
  migration: AutocommitDataMigrationScript
): Promise<AdvisoryLockSession | null> => {
  const deadline = Date.now() + TRANSACTION_TIMEOUT;
  for (;;) {
    const lock = await tryDataMigrationLock(migration);
    if (lock) return lock;
    if ((await readDataMigrationStatus(prisma, migration.id)) === "applied") return null;
    if (Date.now() >= deadline) {
      throw new Error(
        `Data migration ${migration.name} is still running in another process after 30 minutes.`
      );
    }
    logger.info(`Data migration ${migration.name} is running in another process. Waiting...`);
    await new Promise((resolve) => setTimeout(resolve, LOCK_WAIT_INTERVAL_MS));
  }
};

// Called while holding the lock, so no other runner is working on the migration and any status can be taken
// over: a 'pending' row here belongs to a run that died. Returns false when there is nothing left to do.
// Status writes go through the lock's own session: if that session is gone, so is the lock, and the write
// fails instead of overwriting the status a replacement runner owns now.
const claimAutocommitDataMigration = async (
  migration: AutocommitDataMigrationScript,
  lock: AdvisoryLockSession
): Promise<boolean> => {
  const status = await readDataMigrationStatus(prisma, migration.id);

  if (status === "applied") {
    logger.info(`Data migration ${migration.name} was completed by another runner. Skipping...`);
    return false;
  }

  if (status === "pending") {
    logger.warn(`Data migration ${migration.name} was interrupted before it finished. Resuming...`);
  } else if (status === "failed") {
    logger.info(`Data migration ${migration.name} failed previously. Retrying...`);
  }

  await lock.client.query(
    `INSERT INTO "DataMigration" (id, name, status) VALUES ($1, $2, 'pending')
    ON CONFLICT (id) DO UPDATE SET status = 'pending', finished_at = NULL`,
    [migration.id, migration.name]
  );
  return true;
};

const executeAutocommitDataMigration = async (
  migration: AutocommitDataMigrationScript,
  lock: AdvisoryLockSession
): Promise<void> => {
  try {
    await migration.run({ prisma, signal: lock.signal, databaseUrl: requireMigrationDatabaseUrl() });
    // A runner that lost its lock may already have been replaced, so only the lock holder records the result.
    await lock.assertLock();

    // Prisma stores DateTime columns in UTC.
    await lock.client.query(
      `UPDATE "DataMigration" SET status = 'applied', finished_at = now() AT TIME ZONE 'UTC' WHERE id = $1`,
      [migration.id]
    );
    logger.info(`Data migration ${migration.name} completed successfully`);
  } catch (error) {
    logger.error(loggableError(error), `Data migration ${migration.name} failed`);
    if (!lock.signal.aborted) {
      // A failure here means the lock is gone too; the row stays 'pending' and the next run resumes it.
      await lock.client
        .query(`UPDATE "DataMigration" SET status = 'failed' WHERE id = $1`, [migration.id])
        .catch((writeError: unknown) => {
          logger.warn(loggableError(writeError), `Could not mark data migration ${migration.name} as failed`);
        });
    }

    throw error;
  }
};

const runAutocommitDataMigration = async (migration: AutocommitDataMigrationScript): Promise<void> => {
  // Checked before locking, so replicas that start together skip a finished migration instead of racing
  // for its lock.
  if ((await readDataMigrationStatus(prisma, migration.id)) === "applied") {
    logger.info(`Data migration ${migration.name} already completed. Skipping...`);
    return;
  }

  const lock = await waitForDataMigrationLock(migration);
  if (!lock) {
    logger.info(`Data migration ${migration.name} was completed by another runner. Skipping...`);
    return;
  }

  try {
    if (await claimAutocommitDataMigration(migration, lock)) {
      await executeAutocommitDataMigration(migration, lock);
    }
  } finally {
    await lock.close().catch((error: unknown) => {
      logger.warn(loggableError(error), `Could not release the lock of data migration ${migration.name}`);
    });
  }
};

export const runDataMigration = async (migration: RunnableMigration): Promise<void> => {
  logger.info(`Running data migration: ${migration.name}`);

  if (migration.transactional === false) {
    await runAutocommitDataMigration(migration);
    return;
  }

  let hasLock = false;

  try {
    await prisma.$transaction(
      async (tx) => {
        // All DataMigration bookkeeping runs on `tx` (not the outer `prisma`
        // client) so the status transitions commit atomically with the changes
        // migration.run makes through `tx`. If the transaction rolls back, the
        // "applied" marker rolls back with it — a migration can never be
        // recorded applied while its data changes are discarded. The failure
        // path below intentionally stays on `prisma`, since it must persist
        // after the transaction has already rolled back.

        // Check if migration has already been run
        const status = await readDataMigrationStatus(tx, migration.id);

        if (status === "pending") {
          throw pendingMigrationError(migration);
        }

        if (status === "applied") {
          logger.info(`Data migration ${migration.name} already completed. Skipping...`);
          return;
        }

        if (status === "failed") {
          logger.info(`Data migration ${migration.name} failed previously. Retrying...`);
        } else {
          // create a new data migration entry with pending status
          await tx.$executeRaw`INSERT INTO "DataMigration" (id, name, status) VALUES (${migration.id}, ${migration.name}, 'pending')`;
          hasLock = true;
        }

        if (migration.run) {
          // Run the actual migration
          await migration.run({
            prisma,
            tx,
          });

          // Mark migration as applied
          await tx.$executeRaw`
              UPDATE "DataMigration"
              SET status = 'applied', finished_at = ${new Date()}
              WHERE id = ${migration.id};
            `;
        }

        logger.info(`Data migration ${migration.name} completed successfully`);
      },
      { timeout: TRANSACTION_TIMEOUT }
    );
  } catch (error) {
    // Record migration failure
    logger.error(loggableError(error), `Data migration ${migration.name} failed`);

    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- hasLock is set inside the transaction callback; TS control-flow analysis cannot see assignments across the closure boundary
    if (hasLock) {
      // Mark migration as failed
      await prisma.$queryRaw`
          INSERT INTO "DataMigration" (id, name, status)
        VALUES (${migration.id}, ${migration.name}, 'failed')
          ON CONFLICT (id) DO UPDATE SET status = 'failed';
        `;
    }

    throw error;
  }
};
