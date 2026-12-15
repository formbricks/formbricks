import { logger } from "@formbricks/logger";
import { loggableError } from "@formbricks/logger/loggable-error";
import { failureSummary } from "./failure-summary";
import { parseMigrationPhase } from "./migration-phases";
import { applyMigrations } from "./migration-runner";

Promise.resolve()
  .then(() => applyMigrations(parseMigrationPhase(process.argv.slice(2))))
  .catch((error: unknown) => {
    // A data migration error can quote row values, so only its name and frames are logged, plus the message
    // of an error known to hold no secret, such as a TLS setting the migrations cannot honour.
    logger.fatal(loggableError(error), failureSummary("Migration failed", error));
    process.exit(1);
  });
