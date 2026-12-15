import { logger } from "@formbricks/logger";
import { loggableError } from "@formbricks/logger/loggable-error";
import { failureSummary } from "./failure-summary";
import { parseMigrationPhase } from "./migration-phases";
import { applyMigrations } from "./migration-runner";

Promise.resolve()
  .then(() => applyMigrations(parseMigrationPhase(process.argv.slice(2))))
  .catch((error: unknown) => {
    // Only the error's name and frames, plus a message failureSummary knows to be safe (see there).
    logger.fatal(loggableError(error), failureSummary("Migration failed", error));
    process.exit(1);
  });
