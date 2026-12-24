import { afterEach, describe, expect, test, vi } from "vitest";

// The migration entry point runs on import and logs a failure as loggableError does, which drops messages
// because they can quote row values or the database URL (ENG-8218). TLS errors supply a fixed hint.
const { applyMigrations, fatal } = vi.hoisted(() => ({ applyMigrations: vi.fn(), fatal: vi.fn() }));

vi.mock("@formbricks/logger", () => ({ logger: { fatal } }));
vi.mock("./migration-runner", () => ({ applyMigrations }));
vi.mock("./migration-phases", () => ({ parseMigrationPhase: () => "maintenance" }));

const PASSWORD = "s3cret-password";
const DATABASE_URL = `postgresql://u:${PASSWORD}@127.0.0.1:1/x`;

type TPrismaCliTls = typeof import("../prisma-cli-tls");

// Each run imports the entry point afresh, and the TLS module with it, so the error class it throws is the one
// the entry point checks for.
const runEntryPoint = async (
  failure: (tls: TPrismaCliTls) => void
): Promise<{ fields: object; msg: string }> => {
  vi.resetModules();
  const tls = await import("../prisma-cli-tls");
  applyMigrations.mockImplementation(() => Promise.resolve().then(() => failure(tls)));
  const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
  await import("./apply-migrations");
  await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
  expect(fatal).toHaveBeenCalledTimes(1);
  const [fields, msg] = fatal.mock.calls[0] as [object, string];
  return { fields, msg };
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("apply-migrations", () => {
  test("logs why a TLS setting stopped the run, without the URL's credentials", async () => {
    const { fields, msg } = await runEntryPoint((tls) =>
      tls.assertPrismaCliTlsSupported(`postgresql://u:${PASSWORD}@127.0.0.1:1/x?ssl=false`, {})
    );

    expect(msg).toBe(
      "Migration failed: Unsupported ssl in the database URL; use ssl=true, or better sslmode=verify-full."
    );
    expect(fields).toMatchObject({ errName: "PrismaCliTlsConfigError" });
    expect(JSON.stringify([fields, msg])).not.toContain(PASSWORD);
  });

  test("logs why an unknown sslmode stopped the run", async () => {
    const { msg } = await runEntryPoint((tls) =>
      tls.assertPrismaCliTlsSupported(`postgresql://u:${PASSWORD}@127.0.0.1:1/x?sslmode=bogus`, {})
    );

    expect(msg).toMatch(/^Migration failed: Unsupported sslmode in the database URL; use one of disable, /);
    expect(msg).not.toContain(PASSWORD);
  });

  test.each([
    {
      query: "sslmode=req\tuire",
      hint: "The database URL holds a tab, newline or other control character; remove it.",
    },
    {
      query: "sslmode=require&x=a b\uD800",
      hint: "The database URL is not well-formed text; pg cannot read it.",
    },
    {
      query: "ssl%6Dode=require",
      hint: "A TLS parameter name is percent-encoded in the database URL. Write the name without escapes.",
    },
    {
      query: "sslmode=verify%2Dfull&x=a b",
      hint: "The app and migration drivers read a TLS setting differently. Encode literal spaces as %20 and fix malformed percent escapes in the database URL.",
    },
    {
      query: "sslmode=",
      hint: "A TLS parameter is empty in the database URL. Set a value or remove the parameter.",
    },
    {
      query: "sslaccept=strict&sslaccept=accept_invalid_certs",
      hint: "The database URL sets sslaccept more than once with different values; keep only one.",
    },
    {
      query: "sslmode=require&sslrootcert=system",
      hint: "sslrootcert=system requires sslmode=verify-full. Check sslmode in the database URL and PGSSLMODE.",
    },
    {
      query: "ssl=true",
      env: { PGSSLMODE: "disable" },
      hint: "PGSSLMODE would make migrations use weaker TLS than the database URL. Set sslmode in the database URL instead.",
    },
  ])("logs the specific TLS diagnostic for $query", async ({ query, env = {}, hint }) => {
    const { fields, msg } = await runEntryPoint((tls) =>
      tls.assertPrismaCliTlsSupported(`${DATABASE_URL}?${query}`, env)
    );

    expect(msg).toBe(`Migration failed: ${hint}`);
    expect(fields).toMatchObject({ errName: "PrismaCliTlsConfigError" });
    expect(JSON.stringify([fields, msg])).not.toContain(PASSWORD);
  });

  test("explains an unreadable CA without logging the configured path", async () => {
    const { fields, msg } = await runEntryPoint((tls) =>
      tls.assertPrismaCliTlsSupported("postgresql://u@127.0.0.1:1/x?sslmode=verify-full", {
        PGSSLROOTCERT: "/private-ca-path-for-this-test/formbricks/ca.pem",
      })
    );

    expect(msg).toContain("The configured root certificate file is unreadable");
    expect(JSON.stringify([fields, msg])).not.toContain("private-ca-path-for-this-test");
  });

  test("logs any other error by name and frames only, never its message", async () => {
    const { fields, msg } = await runEntryPoint(() => {
      throw new Error(`connect failed for postgresql://u:${PASSWORD}@db/x`);
    });

    expect(msg).toBe("Migration failed");
    expect(fields).toMatchObject({ errName: "Error" });
    expect(JSON.stringify([fields, msg])).not.toContain(PASSWORD);
  });
});
