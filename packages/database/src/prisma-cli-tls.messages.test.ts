import { describe, expect, test } from "vitest";
import { PrismaCliTlsConfigError, resolvePrismaCliTls } from "./prisma-cli-tls";

// The migration runner logs a PrismaCliTlsConfigError's message (scripts/failure-summary.ts), so no rejection
// may quote the URL. Each case reaches one rejection with a URL whose user, password, host and database are
// distinctive, and none of them may appear in the message.
const SECRETS = ["leakuser", "leakpass", "leakhost.example", "leakdb"];
const base = "postgresql://leakuser:leakpass@leakhost.example:5432/leakdb";

const cases: [string, string, NodeJS.ProcessEnv?][] = [
  ["a control character", `${base}?sslmode=req\tuire`],
  ["text pg cannot read", `${base}?sslmode=require&x=a b\uD800`],
  ["a percent-encoded TLS parameter name", `${base}?ssl%6Dode=require`],
  ["a TLS value pg reads differently", `${base}?sslmode=verify%2Dfull&x=a b`],
  ["an empty TLS parameter", `${base}?sslmode=`],
  ["conflicting sslaccept values", `${base}?sslaccept=strict&sslaccept=accept_invalid_certs`],
  ["an unknown sslmode", `${base}?sslmode=bogus`],
  ["an unsupported ssl value", `${base}?ssl=false`],
  ["an unknown sslnegotiation", `${base}?sslnegotiation=bogus`],
  ["an unknown PGSSLMODE", base, { PGSSLMODE: "bogus" }],
  ["sslrootcert=system under a weaker sslmode", `${base}?sslmode=require&sslrootcert=system`],
  ["sslrootcert=system under a weaker PGSSLMODE", `${base}?sslrootcert=system`, { PGSSLMODE: "require" }],
  ["a PGSSLMODE weaker than the URL", `${base}?ssl=true`, { PGSSLMODE: "disable" }],
  ["an unreadable sslrootcert", `${base}?sslmode=verify-full&sslrootcert=/run/certs/missing.pem`],
];

describe("PrismaCliTlsConfigError messages", () => {
  test.each(cases)("never quote the database URL for %s", (_name, url, env = {}) => {
    let thrown: unknown;
    try {
      resolvePrismaCliTls(url, env, () => false);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(PrismaCliTlsConfigError);
    const { message } = thrown as PrismaCliTlsConfigError;
    for (const secret of SECRETS) expect(message).not.toContain(secret);
  });
});
