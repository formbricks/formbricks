import "server-only";
import { logger } from "@formbricks/logger";

const MAX_LOGGED_URL_LENGTH = 200;

/**
 * Origin and path only: a URL's query string can carry a per-tenant secret, and logs leave the box. A URL
 * that does not parse is described as a fixed placeholder, and a long one is cut, so a string an
 * unauthenticated caller chose can neither carry a secret into a log nor fill it.
 */
export const describeUrlForLog = (value: string): string => {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`.slice(0, MAX_LOGGED_URL_LENGTH);
  } catch {
    return "(invalid URL)";
  }
};

type TExactAllowlistConfig = {
  /** The entries this build always allows, each an exact string. */
  builtIn: readonly string[];
  /** The operator's additions, read from env on first use. */
  readOperatorEntries: () => readonly string[] | undefined;
  /** Logged once, with the operator's entries under `logField`, when there are any. */
  logField: string;
  logMessage: string;
};

/**
 * An allowlist of exact strings: built-in entries plus an operator's env additions (the DCR redirect URIs
 * of ENG-3086/ENG-3471, the CIMD client_ids of ENG-2395). Entries match by exact string, never by prefix,
 * host or wildcard, so a lookalike host, another path, a trailing slash or an added query is a different
 * entry and is refused.
 *
 * The returned getter builds the set once per process: env does not change at runtime.
 */
export const createExactAllowlist = ({
  builtIn,
  readOperatorEntries,
  logField,
  logMessage,
}: TExactAllowlistConfig): (() => ReadonlySet<string>) => {
  let allowed: ReadonlySet<string> | undefined;

  return () => {
    if (!allowed) {
      const operatorEntries = readOperatorEntries() ?? [];
      if (operatorEntries.length > 0) {
        logger.info({ [logField]: operatorEntries.map(describeUrlForLog) }, logMessage);
      }
      allowed = new Set<string>([...builtIn, ...operatorEntries]);
    }
    return allowed;
  };
};
