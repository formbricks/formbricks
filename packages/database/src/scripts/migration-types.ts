import { PrismaClient } from "../prisma";

export interface DataMigrationContext {
  prisma: PrismaClient;
  tx: Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends">;
}

// Context for a migration that opted out of the runner's transaction: only the autocommit client.
export interface AutocommitDataMigrationContext {
  prisma: PrismaClient;
  /** The runner's resolved migration connection, for online DDL on a dedicated session. */
  databaseUrl?: string;
  // Aborts when the runner loses its lock, because another runner may then take the migration over.
  // Check it between chunks and stop.
  signal: AbortSignal;
}

interface MigrationScriptBase {
  id?: string;
  name: string;
}

// The default: `run` executes inside one runner transaction, together with the DataMigration bookkeeping.
export interface MigrationScript extends MigrationScriptBase {
  run?: (context: DataMigrationContext) => Promise<void>;
  transactional?: true;
  type: "data" | "schema";
}

// Opt-out for high-volume backfills that commit in chunks. The runner opens no transaction, so `run` is
// not bound by the 30-minute limit and holds no locks between chunks. Instead it holds an advisory lock for
// the migration, so a 'pending' row with no lock holder marks a run that died, and the next runner resumes
// it. `run` must therefore be safe to re-run: nothing rolls back its writes, and a resumed run starts again
// from the top.
export interface AutocommitDataMigrationScript extends MigrationScriptBase {
  // Required here: the id keys both the DataMigration row and the advisory lock.
  id: string;
  run: (context: AutocommitDataMigrationContext) => Promise<void>;
  transactional: false;
  type: "data";
}

// What the runner loads and runs. A separate type, so code that calls an existing migration's `run` keeps
// the single `MigrationScript` signature.
export type RunnableMigration = MigrationScript | AutocommitDataMigrationScript;
