import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  LegacyTwoFactorShapeError,
  buildReencodedTwoFactorData,
} from "@/modules/auth/lib/cutover/reencode-two-factor";
import { LegacyTwoFactorUnreadableError, copyUserLegacyTwoFactor } from "./legacy-two-factor-copy";

vi.mock("@/modules/auth/lib/cutover/reencode-two-factor", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth/lib/cutover/reencode-two-factor")>()),
  buildReencodedTwoFactorData: vi.fn(),
}));

const legacyUser = {
  id: "user_1",
  twoFactorEnabled: true,
  twoFactorSecret: "enc-secret",
  backupCodes: "enc-codes",
};

/**
 * The values bound into the one write. The SQL around them (insert-only, the snapshot check, `FOR SHARE`)
 * is proven against real Postgres in better-auth-two-factor-verify.integration.test.ts, "the fallback copy
 * of an old setup".
 */
const boundValues = (): unknown[] => {
  expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
  const [, ...values] = prisma.$executeRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
  return values;
};

describe("copyUserLegacyTwoFactor", () => {
  beforeEach(() => {
    vi.mocked(buildReencodedTwoFactorData).mockResolvedValue({
      secret: "ba-secret",
      backupCodes: "ba-codes",
    });
    prisma.$executeRaw.mockResolvedValue(1);
  });

  test("re-encodes the old columns with the auth secret and writes the result for that user", async () => {
    await copyUserLegacyTwoFactor(legacyUser, "auth-secret");

    expect(buildReencodedTwoFactorData).toHaveBeenCalledWith("enc-secret", "enc-codes", "auth-secret");
    const values = boundValues();
    expect(values).toEqual(expect.arrayContaining(["ba-secret", "ba-codes", "user_1"]));
    // The write is guarded by the columns as they were read, so it carries the old values as well.
    expect(values).toEqual(expect.arrayContaining(["enc-secret", "enc-codes"]));
  });

  test("gives each copy its own row id", async () => {
    await copyUserLegacyTwoFactor(legacyUser, "auth-secret");
    await copyUserLegacyTwoFactor(legacyUser, "auth-secret");

    // Whatever its position, the id is the one bound value that isn't the user's data.
    const known = new Set(["ba-secret", "ba-codes", "user_1", "enc-secret", "enc-codes"]);
    const ids = prisma.$executeRaw.mock.calls.map(([, ...values]: unknown[]) =>
      values.filter((value) => !known.has(value as string))
    );
    expect(ids).toEqual([[expect.any(String)], [expect.any(String)]]);
    expect(ids[0][0]).not.toBe(ids[1][0]);
  });

  test("copies a setup with no stored backup codes, guarding on the column being null", async () => {
    await copyUserLegacyTwoFactor({ ...legacyUser, backupCodes: null }, "auth-secret");

    expect(buildReencodedTwoFactorData).toHaveBeenCalledWith("enc-secret", null, "auth-secret");
    expect(boundValues()).toEqual(expect.arrayContaining(["ba-secret", "ba-codes", "user_1", null]));
  });

  test.each([
    ["2FA is off (an abandoned setup)", { ...legacyUser, twoFactorEnabled: false }],
    ["there is no old secret", { ...legacyUser, twoFactorSecret: null }],
  ])("copies nothing when %s", async (_, user) => {
    await copyUserLegacyTwoFactor(user, "auth-secret");

    expect(buildReencodedTwoFactorData).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  test.each([
    ["don't decrypt", new Error("bad decrypt")],
    ["don't have the shape the migration accepts", new LegacyTwoFactorShapeError("secret")],
  ])("throws LegacyTwoFactorUnreadableError when the old values %s, and writes nothing", async (_, cause) => {
    vi.mocked(buildReencodedTwoFactorData).mockRejectedValueOnce(cause);

    const error = await copyUserLegacyTwoFactor(legacyUser, "auth-secret").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LegacyTwoFactorUnreadableError);
    expect((error as Error).cause).toBe(cause);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  test("lets a database error through as itself", async () => {
    const dbError = new Error("connection reset");
    prisma.$executeRaw.mockRejectedValueOnce(dbError);

    await expect(copyUserLegacyTwoFactor(legacyUser, "auth-secret")).rejects.toBe(dbError);
  });
});
