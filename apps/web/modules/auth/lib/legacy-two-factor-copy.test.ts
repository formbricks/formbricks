import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { buildReencodedTwoFactorData } from "@/modules/auth/lib/cutover/reencode-two-factor";
import { LegacyTwoFactorUnreadableError, copyUserLegacyTwoFactor } from "./legacy-two-factor-copy";

vi.mock("@/modules/auth/lib/cutover/reencode-two-factor", () => ({
  buildReencodedTwoFactorData: vi.fn(),
}));

const legacyUser = {
  id: "user_1",
  twoFactorEnabled: true,
  twoFactorSecret: "enc-secret",
  backupCodes: "enc-codes",
};

/** The SQL text and bound values of the one `$executeRaw` call. */
const insertCall = () => {
  const [strings, ...values] = prisma.$executeRaw.mock.calls[0] as unknown as [
    TemplateStringsArray,
    ...unknown[],
  ];
  return { sql: strings.join("?").replaceAll(/\s+/g, " "), values };
};

describe("copyUserLegacyTwoFactor", () => {
  beforeEach(() => {
    vi.mocked(buildReencodedTwoFactorData).mockResolvedValue({
      secret: "ba-secret",
      backupCodes: "ba-codes",
    });
    prisma.$executeRaw.mockResolvedValue(1);
  });

  test("inserts the re-encoded setup, never updating a row, only while the old columns still hold it", async () => {
    await copyUserLegacyTwoFactor(legacyUser, "auth-secret");

    expect(buildReencodedTwoFactorData).toHaveBeenCalledWith("enc-secret", "enc-codes", "auth-secret");
    const { sql, values } = insertCall();
    expect(sql).toContain('INSERT INTO "TwoFactor"');
    expect(sql).toContain('ON CONFLICT ("userId") DO NOTHING');
    expect(sql).not.toMatch(/DO UPDATE/i);
    expect(sql).toContain(
      'u."twoFactorEnabled" AND u."twoFactorSecret" = ? AND u."backupCodes" IS NOT DISTINCT FROM ?'
    );
    expect(sql).toContain("FOR SHARE ON CONFLICT");
    expect(values).toEqual([
      expect.any(String),
      "ba-secret",
      "ba-codes",
      "user_1",
      "enc-secret",
      "enc-codes",
    ]);
  });

  test.each([
    ["2FA is off (an abandoned setup)", { ...legacyUser, twoFactorEnabled: false }],
    ["there is no old secret", { ...legacyUser, twoFactorSecret: null }],
  ])("copies nothing when %s", async (_, user) => {
    await copyUserLegacyTwoFactor(user, "auth-secret");

    expect(buildReencodedTwoFactorData).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  test("throws LegacyTwoFactorUnreadableError when the old values don't decrypt, and writes nothing", async () => {
    vi.mocked(buildReencodedTwoFactorData).mockRejectedValueOnce(new Error("bad decrypt"));

    await expect(copyUserLegacyTwoFactor(legacyUser, "auth-secret")).rejects.toBeInstanceOf(
      LegacyTwoFactorUnreadableError
    );
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  test("lets a database error through as itself", async () => {
    prisma.$executeRaw.mockRejectedValueOnce(new Error("connection reset"));

    await expect(copyUserLegacyTwoFactor(legacyUser, "auth-secret")).rejects.toThrow("connection reset");
  });
});
