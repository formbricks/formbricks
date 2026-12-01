import { prisma } from "@/lib/__mocks__/database";
import { describe, expect, test, vi } from "vitest";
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
  test("reads the user, their credential password account and their 2FA row in one query", async () => {
    prisma.user.findUnique.mockResolvedValue(row(1, null));
    await getTwoFactorAccount("user_1");
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: "user_1" },
      select: {
        id: true,
        email: true,
        locale: true,
        twoFactorEnabled: true,
        twoFactor: { select: { verified: true } },
        accounts: {
          where: { provider: "credential", providerAccountId: "user_1", password: { not: null } },
          select: { id: true },
          take: 1,
        },
      },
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
