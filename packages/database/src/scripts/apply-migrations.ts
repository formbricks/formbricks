import { logger } from "@formbricks/logger";
import { loggableError } from "@formbricks/logger/loggable-error";
import { PrismaCliTlsConfigError } from "../tls-url-guards";
import { parseMigrationPhase } from "./migration-phases";
import { applyMigrations } from "./migration-runner";

Promise.resolve()
  .then(() => applyMigrations(parseMigrationPhase(process.argv.slice(2))))
  .catch((error: unknown) => {
    // TLS configuration errors name the setting to fix. Other errors can include row data or credentials.
    const summary =
      error instanceof PrismaCliTlsConfigError ? `Migration failed: ${error.logHint}` : "Migration failed";
    logger.fatal(loggableError(error), summary);
    process.exit(1);
  });
