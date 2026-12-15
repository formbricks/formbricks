import { PrismaCliTlsConfigError } from "../tls-url-guards";

/**
 * `summary`, followed by the error's message when that message is known to hold no secret.
 *
 * Migration failures are logged with loggableError, which drops every message: a data migration's error can
 * quote row values, and a driver's can quote the URL. A PrismaCliTlsConfigError is built from fixed text, TLS
 * parameter names, validated sslmode values and the sslrootcert path the operator gave, so it never carries the
 * URL's user, password, host or database; prisma-cli-tls.messages.test.ts holds every rejection to that. Its
 * message is the only place that names the TLS setting to fix.
 */
export const failureSummary = (summary: string, error: unknown): string =>
  error instanceof PrismaCliTlsConfigError ? `${summary}: ${error.message}` : summary;
