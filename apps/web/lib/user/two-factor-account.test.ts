import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { getTwoFactorAccount, hasPendingTwoFactorSetup } from "./two-factor-account";

vi.mock("server-only", () => ({}));

const row = (accounts: number, twoFactor: { verified: boolean } | null) =>
  ({
    id: "user_1",
    email: "a@example.com",
    locale: "de-DE",
    twoFactorEnabled: false,
    twoFactor,
    accounts: Array.from({ length: accounts }, (_, i) => ({ id: `acc_${i}` })),
  }) as never;

describe("getTwoFactorAccount", () => {
  beforeEach(() => {
    // The read runs inside a transaction; hand the callback the mocked client as its transaction client.
    prisma.$transaction.mockImplementation(((fn: (tx: typeof prisma) => unknown) => fn(prisma)) as never);
  });

  // Prisma reads the 2FA row with its own statement; one snapshot keeps it consistent with the flag.
  test("reads the flag and the 2FA row in one REPEATABLE READ snapshot", async () => {
    prisma.user.findUnique.mockResolvedValue(row(1, { verified: true }));
    await getTwoFactorAccount("user_1");
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    });
  });

  test("an account with a credential password can use 2FA", async () => {
    prisma.user.findUnique.mockResolvedValue(row(1, { verified: true }));
    await expect(getTwoFactorAccount("user_1")).resolves.toEqual({
      id: "user_1",
      email: "a@example.com",
      locale: "de-DE",
      twoFactorEnabled: false,
      twoFactor: { verified: true },
      hasPassword: true,
    });
  });

  test("an account without a password has nothing for 2FA to protect", async () => {
    prisma.user.findUnique.mockResolvedValue(row(0, null));
    await expect(getTwoFactorAccount("user_1")).resolves.toMatchObject({ hasPassword: false });
  });

  test("a missing user is null", async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(getTwoFactorAccount("user_1")).resolves.toBeNull();
  });
});

describe("hasPendingTwoFactorSetup", () => {
  test.each([
    [null, false],
    [{ verified: false }, true],
    [{ verified: true }, false],
  ])("a 2FA row of %j is a pending setup: %s", (twoFactor, pending) => {
    expect(hasPendingTwoFactorSetup({ twoFactor })).toBe(pending);
  });
});
