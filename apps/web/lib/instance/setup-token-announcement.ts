import "server-only";
import { setTimeout as delay } from "node:timers/promises";
import { logger } from "@formbricks/logger";
import { E2E_TESTING, IS_PRODUCTION, WEBAPP_URL } from "@/lib/constants";
import { readInstanceSetupState } from "@/lib/instance/setup-state";
import {
  deleteGeneratedSetupToken,
  ensureGeneratedSetupToken,
  isSetupTokenOperatorSet,
  isSetupTokenRequired,
} from "@/lib/instance/setup-token";
import { loggableError } from "@/lib/utils/loggable-error";
import { trimTrailingSlashes } from "@/lib/utils/strings";

/** With the backoff below, about an hour: far longer than a first install's migrations take. */
export const ANNOUNCEMENT_MAX_ATTEMPTS = 125;
const RETRY_BASE_DELAY_MS = 1_000;
const RETRY_MAX_DELAY_MS = 30_000;

/**
 * Write straight to stdout, on purpose. The logger would drop the line at a higher `LOG_LEVEL` and export
 * it over OTLP, and Sentry records `console.*` calls as breadcrumbs: the token must reach the container's
 * own output every time and nothing else (docs/adr/0111).
 */
const printToConsole = (lines: string[]): void => {
  process.stdout.write(`\n${lines.join("\n")}\n\n`);
};

/**
 * The Cloud switch opens sign-up too, so a new self-hosted instance that sets it by mistake asks nobody for
 * a token. `E2E_TESTING` has its own warning ({@link warnOnE2eTestingInProduction}).
 */
const warnWhenAnyoneCanSetUp = async (): Promise<void> => {
  if (!IS_PRODUCTION || E2E_TESTING) return;
  if ((await readInstanceSetupState()) !== "fresh") return;
  logger.warn(
    "This instance has no administrator and asks for no setup token, so anyone who can reach it can create " +
      "one. IS_FORMBRICKS_CLOUD turns the token off: unset it on a self-hosted instance, or set SETUP_TOKEN."
  );
};

/**
 * While the instance has no administrator, print how to create one. Runs on every boot, so a restart
 * brings a lost token back. The token and the URL stay on separate lines: a link that carried the token
 * would end up in browser history and proxy logs.
 */
export const announceSetupToken = async (): Promise<void> => {
  if (!isSetupTokenRequired()) {
    await warnWhenAnyoneCanSetUp();
    return;
  }

  if ((await readInstanceSetupState()) !== "fresh") {
    await deleteGeneratedSetupToken();
    return;
  }

  const intro = [
    "Formbricks has no administrator yet. Create the first one at:",
    `${trimTrailingSlashes(WEBAPP_URL)}/setup/intro`,
  ];
  if (isSetupTokenOperatorSet()) {
    printToConsole([...intro, "The page asks for the SETUP_TOKEN set in this instance's configuration."]);
    return;
  }

  const token = await ensureGeneratedSetupToken();
  // Setup can finish on another replica between the first read and the insert.
  if ((await readInstanceSetupState()) !== "fresh") {
    await deleteGeneratedSetupToken();
    return;
  }
  printToConsole([...intro, "The page asks for this setup token:", `setup_token=${token}`]);
};

/**
 * {@link announceSetupToken} for boot: never throws, and retries while the database is unreachable or not
 * migrated yet. Setup stays closed until it succeeds, because no token exists to be accepted.
 */
export const announceSetupTokenOnBoot = async (): Promise<void> => {
  for (let attempt = 1; attempt <= ANNOUNCEMENT_MAX_ATTEMPTS; attempt++) {
    try {
      await announceSetupToken();
      return;
    } catch (error) {
      if (attempt === 1) {
        logger.warn(
          loggableError(error),
          "Could not check yet whether this instance needs its first administrator; retrying in the background. Is the database migrated?"
        );
      }
      if (attempt === ANNOUNCEMENT_MAX_ATTEMPTS) {
        logger.error(
          loggableError(error),
          "Could not check whether this instance needs its first administrator. If it has none yet, restart it once the database is ready"
        );
        return;
      }
    }
    await delay(Math.min(RETRY_BASE_DELAY_MS * 2 ** (attempt - 1), RETRY_MAX_DELAY_MS), undefined, {
      ref: false,
    });
  }
};

/** `E2E_TESTING` opens sign-up and drops the setup token, so a real instance must never run with it. */
export const warnOnE2eTestingInProduction = (): void => {
  if (!IS_PRODUCTION || !E2E_TESTING) return;
  logger.warn(
    "E2E_TESTING is set on a production build. It is for automated tests only: it opens sign-up and lets " +
      "anyone create the first administrator without a setup token. Unset it on a real instance."
  );
};
