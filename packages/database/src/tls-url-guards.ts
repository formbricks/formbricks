import { SSLACCEPT_CONFLICT_MESSAGE, rawQueryString, splitConnectionUrl } from "./connection-url";

// Guards that make the migrations read a database URL's TLS settings exactly as the app's node-postgres does, so
// prisma-cli-tls can translate them without a parser differential. pg reads the URL through pg-connection-string,
// which follows WHATWG URL parsing plus one quirk of its own; Prisma's url crate follows WHATWG parsing too.

export const PRISMA_CLI_SSL_MODES: readonly string[] = [
  "disable",
  "allow",
  "prefer",
  "require",
  "verify-ca",
  "verify-full",
  "no-verify",
];

const tlsConfigHints = {
  unsupportedSsl: "Unsupported ssl in the database URL; use ssl=true, or better sslmode=verify-full.",
  unsupportedUrlSslMode: `Unsupported sslmode in the database URL; use one of ${PRISMA_CLI_SSL_MODES.join(", ")}.`,
  unsupportedEnvSslMode: `Unsupported sslmode in PGSSLMODE; use one of ${PRISMA_CLI_SSL_MODES.join(", ")}.`,
  unsupportedSslNegotiation: "Unsupported sslnegotiation in the database URL; use postgres or direct.",
  unreadableRootCert:
    "The configured root certificate file is unreadable. Check the certificate mount and permissions.",
  controlCharacter: "The database URL holds a tab, newline or other control character; remove it.",
  malformedUrlText: "The database URL is not well-formed text; pg cannot read it.",
  encodedTlsParameter:
    "A TLS parameter name is percent-encoded in the database URL. Write the name without escapes.",
  inconsistentTlsEncoding:
    "The app and migration drivers read a TLS setting differently. Encode literal spaces as %20 and fix malformed percent escapes in the database URL.",
  emptyTlsParameter: "A TLS parameter is empty in the database URL. Set a value or remove the parameter.",
  conflictingSslAccept: SSLACCEPT_CONFLICT_MESSAGE,
  systemRootCertRequiresVerifyFull:
    "sslrootcert=system requires sslmode=verify-full. Check sslmode in the database URL and PGSSLMODE.",
  weakerEnvSslMode:
    "PGSSLMODE would make migrations use weaker TLS than the database URL. Set sslmode in the database URL instead.",
} as const;

type TTlsConfigHint = keyof typeof tlsConfigHints;

/** A database TLS setting the Prisma CLI cannot honour. */
export class PrismaCliTlsConfigError extends Error {
  constructor(
    message: string,
    private readonly hint: TTlsConfigHint
  ) {
    super(message);
    this.name = "PrismaCliTlsConfigError";
  }

  static withHint(hint: TTlsConfigHint): PrismaCliTlsConfigError {
    return new PrismaCliTlsConfigError(tlsConfigHints[hint], hint);
  }

  /** Only fixed diagnostics are suitable for the migration log. */
  get logHint(): string {
    return tlsConfigHints[this.hint];
  }
}

/** Every query parameter pg, libpq or Prisma reads as a TLS setting. */
export const TLS_PARAMS = [
  "ssl",
  "sslmode",
  "sslrootcert",
  "sslcert",
  "sslkey",
  "sslaccept",
  "sslnegotiation",
];
const TLS_PARAM_NAMES = new Set(TLS_PARAMS);

// WHATWG URL parsing trims leading and trailing C0 controls and spaces and deletes tabs and newlines anywhere, so
// "ss\tl=true" reaches pg and Prisma as ssl=true.
// Every code point compared here is below U+0080, so a surrogate pair never matches either check.
const codePointAt = (text: string, index: number): number => text.codePointAt(index) ?? 0;
const isEdgeWhitespace = (code: number): boolean => code <= 0x20;
const isControlCharacter = (code: number): boolean => code <= 0x1f || code === 0x7f;

/** Trims the URL as WHATWG parsing does, and rejects control characters it would delete or keep inside it. */
export const trimConnectionUrl = (databaseUrl: string): string => {
  let start = 0;
  let end = databaseUrl.length;
  while (start < end && isEdgeWhitespace(codePointAt(databaseUrl, start))) start += 1;
  while (end > start && isEdgeWhitespace(codePointAt(databaseUrl, end - 1))) end -= 1;
  const trimmed = databaseUrl.slice(start, end);
  for (let index = 0; index < trimmed.length; index += 1) {
    if (isControlCharacter(codePointAt(trimmed, index))) {
      throw PrismaCliTlsConfigError.withHint("controlCharacter");
    }
  }
  return trimmed;
};

// pg-connection-string's parse() re-encodes the whole URL with encodeURI when it holds a space or a malformed
// % escape, then restores only escapes of two decimal digits. A name or value escaped with a hex letter then
// reaches pg still escaped ("ssl%6Dode"), while Prisma and URLSearchParams decode it ("sslmode"). The tests check
// this against pg-connection-string itself.
const PG_REENCODE_TRIGGER = / |%[^a-f0-9]|%[a-f0-9][^a-f0-9]/i;

/** The query parameters as pg-connection-string reads them, when that can differ from URLSearchParams. */
const pgQueryParams = (databaseUrl: string): URLSearchParams | undefined => {
  // pg reads a URL that starts with "/" as a socket path with no query; Prisma does not accept that form.
  if (databaseUrl.startsWith("/") || !PG_REENCODE_TRIGGER.test(databaseUrl)) return undefined;
  let reencoded: string;
  try {
    reencoded = encodeURI(databaseUrl).replace(/%25(\d\d)/g, "%$1");
  } catch (err) {
    // encodeURI throws URIError only, for a lone surrogate, which pg's parse() cannot read either.
    if (!(err instanceof URIError)) throw err;
    throw PrismaCliTlsConfigError.withHint("malformedUrlText");
  }
  return splitConnectionUrl(reencoded).params;
};

const sequenceEqual = (left: string[], right: string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

/**
 * Rejects TLS parameters that pg would read differently from Prisma and URLSearchParams. `rawDatabaseUrl` is the
 * URL as pg gets it, untrimmed; `params` are the parameters the migrations read.
 */
export const assertPgReadsTlsAlike = (rawDatabaseUrl: string, params: URLSearchParams): void => {
  for (const segment of rawQueryString(rawDatabaseUrl).split("&")) {
    const rawName = segment.split("=", 1)[0];
    if (!rawName.includes("%")) continue;
    const [name] = new URLSearchParams(segment).keys();
    if (TLS_PARAM_NAMES.has(name)) {
      throw new PrismaCliTlsConfigError(
        `A TLS parameter name in the database URL is percent-encoded, which pg may not decode; write it as ${name}.`,
        "encodedTlsParameter"
      );
    }
  }

  const pgParams = pgQueryParams(rawDatabaseUrl);
  if (pgParams === undefined) return;
  for (const name of TLS_PARAMS) {
    if (!sequenceEqual(params.getAll(name), pgParams.getAll(name))) {
      throw new PrismaCliTlsConfigError(
        `The app's database driver reads ${name} in the database URL differently from the migrations, because ` +
          `the URL holds a space or a malformed % escape. Encode spaces as %20, and write ${name} without % escapes.`,
        "inconsistentTlsEncoding"
      );
    }
  }
};
