import {
  TOTP_URI,
  USER_ID,
  betterAuthError,
  enroll,
  lastAudit,
  mockUserRow,
  mocks,
  pendingUser,
  user,
} from "../__mocks__/two-factor-routes";
import { prisma } from "@/lib/__mocks__/database";
import jsQR from "jsqr";
import sharp from "sharp";
import { describe, expect, test } from "vitest";

/** Rasterizes the image a data URL carries and reads the QR code in it, as a phone camera would. */
const decodeQrDataUrl = async (dataUrl: string): Promise<string | undefined> => {
  const image = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
  const { data, info } = await sharp(image)
    .resize({ width: 400, kernel: "nearest" })
    .flatten({ background: "#ffffff" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return jsQR(new Uint8ClampedArray(data), info.width, info.height)?.data;
};

/** `POST /api/internal/users/me/two-factor/enrollment`. */
describe("POST /api/internal/users/me/two-factor/enrollment", () => {
  test("the QR code decodes to the same otpauth:// URI", async () => {
    const response = await enroll({ password: "Correct-horse-1" });

    const { data } = await response.json();
    expect(await decodeQrDataUrl(data.qrCodeDataUrl)).toBe(TOTP_URI);
  });

  test("starts a setup and answers 201 with the URI, a QR code and the key, but no backup codes", async () => {
    const response = await enroll({ password: "Correct-horse-1" });

    expect(response.status).toBe(201);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    const { data } = await response.json();
    expect(data).toEqual({
      totpUri: TOTP_URI,
      qrCodeDataUrl: expect.stringMatching(/^data:image\/png;base64,/),
      secret: "JBSWY3DPEHPK3PXP",
    });
    expect(mocks.enableTwoFactor).toHaveBeenCalledWith({
      body: { password: "Correct-horse-1" },
      headers: expect.any(Headers),
    });
    expect(lastAudit()).toMatchObject({
      action: "updated",
      targetType: "twoFactorAuth",
      status: "success",
      targetId: USER_ID,
      oldObject: { twoFactorAuth: "disabled" },
      newObject: { twoFactorAuth: "setup" },
    });
  });

  test("replaces a pending setup with the password, forgetting the step claimed on the old secret", async () => {
    mockUserRow(pendingUser());

    const response = await enroll({ password: "Correct-horse-1" });

    expect(response.status).toBe(201);
    expect(lastAudit()).toMatchObject({ oldObject: { twoFactorAuth: "setup" } });
    expect(prisma.twoFactor.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, verified: false },
      data: { lastAcceptedStep: null },
    });
    expect(prisma.twoFactor.deleteMany).not.toHaveBeenCalled();
  });

  test("clears a verified row left over while 2FA is off once Better Auth checked the password, then starts the setup", async () => {
    mockUserRow(user({ twoFactor: { verified: true } }));
    mocks.enableTwoFactor.mockRejectedValueOnce(betterAuthError("BAD_REQUEST", "TOTP_ALREADY_ENABLED"));
    prisma.twoFactor.deleteMany.mockResolvedValue({ count: 1 });

    const response = await enroll({ password: "Correct-horse-1" });

    expect(response.status).toBe(201);
    expect(prisma.twoFactor.deleteMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, verified: true, user: { twoFactorEnabled: false } },
    });
    expect(mocks.enableTwoFactor).toHaveBeenCalledTimes(2);
  });

  test("clears nothing when the password is wrong", async () => {
    mockUserRow(user({ twoFactor: { verified: true } }));
    mocks.enableTwoFactor.mockRejectedValue(betterAuthError("BAD_REQUEST", "INVALID_PASSWORD"));

    expect((await enroll({ password: "Wrong-horse-1" })).status).toBe(422);
    expect(prisma.twoFactor.deleteMany).not.toHaveBeenCalled();
  });

  test.each([
    ["a row 2FA is on for", 0, 1],
    ["a row still refused after it was cleared", 1, 2],
  ])("answers 409 for %s", async (_name, cleared, enableCalls) => {
    mockUserRow(user({ twoFactor: { verified: true } }));
    mocks.enableTwoFactor.mockRejectedValue(betterAuthError("BAD_REQUEST", "TOTP_ALREADY_ENABLED"));
    prisma.twoFactor.deleteMany.mockResolvedValue({ count: cleared });

    const response = await enroll({ password: "Correct-horse-1" });

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("two_factor_already_enabled");
    expect(mocks.enableTwoFactor).toHaveBeenCalledTimes(enableCalls);
  });

  test.each([
    ["only a pending setup (a confirmation that failed partway)", { verified: false }],
    ["no setup at all (one an SSO recovery removed during a confirmation)", null],
  ])("turns 2FA back off when it is on with %s, then starts over", async (_name, twoFactor) => {
    mockUserRow(user({ twoFactorEnabled: true, twoFactor }));
    prisma.twoFactor.findUnique.mockResolvedValueOnce(twoFactor as never);

    const response = await enroll({ password: "Correct-horse-1" });

    // Which accounts the repair may touch (never one with a verified setup or a 6.2 setup beside it) is
    // shown on Postgres in two-factor-row.integration.test.ts ("settleFailedConfirmation").
    expect(prisma.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: USER_ID }) })
    );
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      { userId: USER_ID },
      "Two-factor was on with no confirmed setup; turned back off"
    );
    expect(response.status).toBe(201);
    expect(mocks.enableTwoFactor).toHaveBeenCalledOnce();
  });

  test("answers 409 when that repair finds 2FA verified after all, changing nothing", async () => {
    mockUserRow(user({ twoFactorEnabled: true, twoFactor: { verified: false } }));
    prisma.twoFactor.findUnique.mockResolvedValueOnce({ verified: true } as never);

    const response = await enroll({ password: "Correct-horse-1" });

    expect(response.status).toBe(409);
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
    expect(mocks.loggerWarn).not.toHaveBeenCalled();
    expect(mocks.enableTwoFactor).not.toHaveBeenCalled();
  });

  // An account with only old data has no verified row but its factor is active.
  test("answers 409 while 2FA is on from before 6.3, with no Better Auth row, without calling Better Auth", async () => {
    mockUserRow(user({ twoFactorEnabled: true }));
    // The old columns hold the setup, so the undo of a flag with no factor leaves it on.
    prisma.user.updateMany.mockResolvedValueOnce({ count: 0 });

    const response = await enroll({ password: "Correct-horse-1" });

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("two_factor_already_enabled");
    expect(prisma.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ twoFactorSecret: null, backupCodes: null }),
      })
    );
    expect(mocks.enableTwoFactor).not.toHaveBeenCalled();
  });

  test("answers 422 on password for a wrong password, audited as a failure", async () => {
    mocks.enableTwoFactor.mockRejectedValue(betterAuthError("BAD_REQUEST", "INVALID_PASSWORD"));

    const response = await enroll({ password: "Wrong-horse-1" });

    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params).toEqual([
      { name: "password", reason: "The password is not correct." },
    ]);
    expect(lastAudit()).toMatchObject({ status: "failure", targetId: USER_ID });
  });

  test("answers 401 when Better Auth finds the session gone (a removal it waited for replaced it)", async () => {
    mocks.enableTwoFactor.mockRejectedValue(betterAuthError("UNAUTHORIZED", "UNAUTHORIZED"));

    const response = await enroll({ password: "Correct-horse-1" });

    expect(response.status).toBe(401);
    expect(lastAudit()).toMatchObject({ status: "failure" });
  });

  test("answers 403 without the licence", async () => {
    mocks.getIsTwoFactorAuthEnabled.mockResolvedValue(false);

    expect((await enroll({ password: "Correct-horse-1" })).status).toBe(403);
    expect(mocks.enableTwoFactor).not.toHaveBeenCalled();
  });

  test("never passes trustDevice or anything but the password", async () => {
    expect((await enroll({ password: "Correct-horse-1", trustDevice: true })).status).toBe(400);
    expect(mocks.enableTwoFactor).not.toHaveBeenCalled();
  });

  test("answers 400 for a missing or oversized password", async () => {
    expect((await enroll({})).status).toBe(400);
    expect((await enroll({ password: "x".repeat(1025) })).status).toBe(400);
  });

  test("sends no email and signs nobody out: nothing changes for sign-in yet", async () => {
    expect((await enroll({ password: "Correct-horse-1" })).status).toBe(201);

    expect(mocks.sendTwoFactorChangedEmail).not.toHaveBeenCalled();
    expect(mocks.revokeUserSessionsExcept).not.toHaveBeenCalled();
  });
});
