import { afterEach, describe, expect, test, vi } from "vitest";

// Pins the runner's wiring to the Prisma CLI TLS translation (ENG-7337): every `migrate deploy` goes
// through runPrismaCli with the migration URL, and a TLS setting the CLI cannot honour stops the run
// before any migration does. The translation itself is tested in ../prisma-cli-tls.test.ts.
const { queryRaw, executeRaw, runPrismaCli, assertPrismaCliTlsSupported } = vi.hoisted(() => {
  // The runner reads its database URL when the module loads; MIGRATE_DATABASE_URL wins over DATABASE_URL.
  process.env.DATABASE_URL = "postgresql://app@runtime-db/formbricks";
  process.env.MIGRATE_DATABASE_URL = "postgresql://migrator@migration-db/formbricks?sslmode=verify-full";
  return {
    queryRaw: vi.fn(),
    executeRaw: vi.fn(),
    runPrismaCli: vi.fn(),
    assertPrismaCliTlsSupported: vi.fn(),
  };
});

vi.mock("../prisma-cli-tls", () => ({ runPrismaCli, assertPrismaCliTlsSupported }));
vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("../prisma-adapter", () => ({ createPrismaPgAdapter: () => ({ adapter: {} }) }));
vi.mock("./online-indexes", () => ({ ensureOnlineIndexes: vi.fn() }));
vi.mock("../prisma", () => ({
  Prisma: { sql: () => ({}), join: () => ({}) },
  PrismaClient: class {
    $queryRaw = queryRaw;
    $executeRaw = executeRaw;
    $disconnect = vi.fn();
  },
}));
// Keep the runner's scratch directory untouched: only the staging calls are stubbed, reads stay real.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const isStaging = (target: unknown) => String(target).includes(".prisma-migrations");
  return {
    default: {
      ...actual,
      mkdir: vi.fn(),
      rm: vi.fn(),
      cp: vi.fn(),
      readdir: (target: string, options?: object) =>
        isStaging(target) ? Promise.resolve([]) : actual.readdir(target, options as never),
    },
  };
});

const { applyMigrations } = await import("./migration-runner");
const { logger } = await import("@formbricks/logger");
const { PrismaCliTlsConfigError } = await import("../tls-url-guards");

afterEach(() => {
  vi.clearAllMocks();
});

describe("migration runner TLS wiring", () => {
  test("applies schema migrations through runPrismaCli with the migration database URL", async () => {
    // A fresh database: nothing applied, no data migration recorded, so one deploy applies the schema. This loads
    // the real migration/ folder, and the fresh path needs at least one data migration in it (there are dozens).
    queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ count: 0n }]);
    executeRaw.mockResolvedValue(0);

    await applyMigrations();

    expect(assertPrismaCliTlsSupported).toHaveBeenCalledWith(process.env.MIGRATE_DATABASE_URL);
    expect(runPrismaCli).toHaveBeenCalledTimes(1);
    const [, args, options] = runPrismaCli.mock.calls[0] as [string, string[], { databaseUrl: string }];
    expect(args.slice(0, 2)).toEqual(["migrate", "deploy"]);
    expect(options.databaseUrl).toBe(process.env.MIGRATE_DATABASE_URL);
  });

  test("stops before any migration when the CLI cannot honour the TLS settings", async () => {
    assertPrismaCliTlsSupported.mockImplementationOnce(() => {
      throw new Error("Unsupported sslmode");
    });

    await expect(applyMigrations()).rejects.toThrow("Unsupported sslmode");

    expect(queryRaw).not.toHaveBeenCalled();
    expect(executeRaw).not.toHaveBeenCalled();
    expect(runPrismaCli).not.toHaveBeenCalled();
  });

  test("rethrows a migration history read failure without logging the database message", async () => {
    const failure = new Error("private database detail");
    queryRaw.mockRejectedValueOnce(failure);

    await expect(applyMigrations()).rejects.toBe(failure);

    expect(logger.error).toHaveBeenCalledWith(
      { errName: "Error", errStack: expect.not.stringContaining("private database detail") as string },
      "Failed to load applied schema migrations"
    );
  });

  test("a failed data migration count stops deployment without logging row details", async () => {
    const failure = new Error("private row data");
    queryRaw.mockResolvedValueOnce([]).mockRejectedValueOnce(failure);

    await expect(applyMigrations()).rejects.toBe(failure);

    expect(runPrismaCli).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      { errName: "Error", errStack: expect.not.stringContaining("private row data") as string },
      "Failed to count recorded data migrations"
    );
  });

  test("logs a fixed hint when a root certificate error stops a schema batch", async () => {
    const reason = 'Root certificate file "/ca.pem" from sslrootcert could not be read (EACCES).';
    queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ count: 0n }]);
    executeRaw.mockResolvedValue(0);
    runPrismaCli.mockRejectedValueOnce(new PrismaCliTlsConfigError(reason, "unreadableRootCert"));

    await expect(applyMigrations()).rejects.toThrow(reason);

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ errName: "PrismaCliTlsConfigError" }),
      expect.stringMatching(
        /^Schema migration batch failed: [^:]+: The configured root certificate file is unreadable\. Check the certificate mount and permissions\.$/
      )
    );
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain("/ca.pem");
  });

  test("logs any other schema batch error without its message", async () => {
    queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ count: 0n }]);
    executeRaw.mockResolvedValue(0);
    runPrismaCli.mockRejectedValueOnce(new Error("P3018 at row value secret-row"));

    await expect(applyMigrations()).rejects.toThrow("secret-row");

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ errName: "Error" }),
      expect.stringMatching(/^Schema migration batch failed: [^:]+$/)
    );
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain("secret-row");
  });
});
