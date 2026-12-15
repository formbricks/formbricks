import { afterEach, describe, expect, test, vi } from "vitest";

// The migration entry point runs on import and logs a failure without its message, except for the errors
// failureSummary lets through (see there for why) (ENG-8218).
const { applyMigrations, fatal } = vi.hoisted(() => ({
  applyMigrations: vi.fn(),
  fatal: vi.fn<(fields: object, msg: string) => void>(),
}));

vi.mock("@formbricks/logger", () => ({ logger: { fatal } }));
vi.mock("./migration-runner", () => ({ applyMigrations }));
vi.mock("./migration-phases", () => ({ parseMigrationPhase: () => "maintenance" }));

const PASSWORD = "s3cret-password";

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
  const [fields, msg] = fatal.mock.calls[0];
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

  test("logs any other error by name and frames only, never its message", async () => {
    const { fields, msg } = await runEntryPoint(() => {
      throw new Error(`connect failed for postgresql://u:${PASSWORD}@db/x`);
    });

    expect(msg).toBe("Migration failed");
    expect(fields).toMatchObject({ errName: "Error" });
    expect(JSON.stringify([fields, msg])).not.toContain(PASSWORD);
  });
});
