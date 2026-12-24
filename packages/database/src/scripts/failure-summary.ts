import { PrismaCliTlsConfigError } from "../tls-url-guards";

/** Adds the fixed TLS hint to a migration failure summary. */
export const failureSummary = (summary: string, error: unknown): string =>
  error instanceof PrismaCliTlsConfigError ? `${summary}: ${error.logHint}` : summary;
