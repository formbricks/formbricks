import { afterEach, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";

vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn() } }));
vi.mock("../prisma-adapter", () => ({ createPrismaPgAdapter: () => ({ adapter: {} }) }));
vi.mock("../prisma", () => ({
  PrismaClient: class {
    $queryRaw = vi.fn().mockRejectedValue(new Error("private query detail"));
    $disconnect = vi.fn().mockRejectedValue(new Error("private connection detail"));
  },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test("SAML setup reports both query and disconnect failures without database details", async () => {
  vi.spyOn(process, "exit").mockImplementation(vi.fn<typeof process.exit>());
  vi.stubEnv("SAML_DATABASE_URL", "postgresql://test:test@localhost:5432/saml");

  await import("./create-saml-database");

  await vi.waitFor(() => expect(logger.error).toHaveBeenCalledTimes(2));
  const fields = { errName: "Error", errStack: expect.not.stringContaining("private ") as string };
  expect(logger.error).toHaveBeenCalledWith(fields, "Error creating database 'saml'");
  expect(logger.error).toHaveBeenCalledWith(fields, "Error creating SAML database");
});
