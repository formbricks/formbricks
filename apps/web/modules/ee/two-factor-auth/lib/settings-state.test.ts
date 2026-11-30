import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { getCredentialPasswordHash } from "@/lib/user/password";
import { getTwoFactorSettingsState } from "./settings-state";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/database", () => ({ prisma: { twoFactor: { findUnique: vi.fn() } } }));
vi.mock("@/lib/user/password", () => ({ getCredentialPasswordHash: vi.fn() }));

describe("getTwoFactorSettingsState", () => {
  beforeEach(() => {
    vi.mocked(getCredentialPasswordHash).mockResolvedValue("hash");
    vi.mocked(prisma.twoFactor.findUnique).mockResolvedValue(null);
  });

  test("reads the user's own credential account and 2FA row", async () => {
    await getTwoFactorSettingsState("user_1");
    expect(getCredentialPasswordHash).toHaveBeenCalledWith("user_1");
    expect(prisma.twoFactor.findUnique).toHaveBeenCalledWith({
      where: { userId: "user_1" },
      select: { verified: true },
    });
  });

  test("an account without a password has nothing to protect", async () => {
    vi.mocked(getCredentialPasswordHash).mockResolvedValue(null);
    await expect(getTwoFactorSettingsState("user_1")).resolves.toMatchObject({ hasPassword: false });
  });

  test.each([
    [null, false],
    [{ verified: false }, true],
    [{ verified: true }, false],
  ])("a 2FA row of %j is a pending setup: %s", async (row, hasPendingSetup) => {
    vi.mocked(prisma.twoFactor.findUnique).mockResolvedValue(row as never);
    await expect(getTwoFactorSettingsState("user_1")).resolves.toEqual({
      hasPassword: true,
      hasPendingSetup,
    });
  });
});
