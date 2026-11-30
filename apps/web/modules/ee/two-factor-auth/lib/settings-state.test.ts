import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { getTwoFactorSettingsState } from "./settings-state";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/database", () => ({ prisma: { user: { findUnique: vi.fn() } } }));

const row = (accounts: number, twoFactor: { verified: boolean } | null) =>
  ({ accounts: Array.from({ length: accounts }, (_, i) => ({ id: `acc_${i}` })), twoFactor }) as never;

describe("getTwoFactorSettingsState", () => {
  beforeEach(() => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(row(1, null));
  });

  test("reads the user's own credential password account and 2FA row, in one query", async () => {
    await getTwoFactorSettingsState("user_1");
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: "user_1" },
      select: {
        twoFactor: { select: { verified: true } },
        accounts: {
          where: { provider: "credential", providerAccountId: "user_1", password: { not: null } },
          select: { id: true },
          take: 1,
        },
      },
    });
  });

  test("an account without a password has nothing to protect", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(row(0, null));
    await expect(getTwoFactorSettingsState("user_1")).resolves.toMatchObject({ hasPassword: false });
  });

  test("a missing user has neither", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    await expect(getTwoFactorSettingsState("user_1")).resolves.toEqual({
      hasPassword: false,
      hasPendingSetup: false,
    });
  });

  test.each([
    [null, false],
    [{ verified: false }, true],
    [{ verified: true }, false],
  ])("a 2FA row of %j is a pending setup: %s", async (twoFactor, hasPendingSetup) => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(row(1, twoFactor));
    await expect(getTwoFactorSettingsState("user_1")).resolves.toEqual({
      hasPassword: true,
      hasPendingSetup,
    });
  });
});
