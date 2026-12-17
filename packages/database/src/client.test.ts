import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

test("shares the app Prisma client across production module evaluations", async () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/formbricks");
  vi.stubGlobal("prisma", undefined);

  const { prisma: firstClient } = await import("./client");
  vi.resetModules();
  const { prisma: secondClient } = await import("./client");

  expect(Object.is(secondClient, firstClient)).toBe(true);
});
