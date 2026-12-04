import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { acquireTwoFactorOperationLock } from "@/app/api/internal/users/me/two-factor/lib/operation-lock";
import { settleFailedConfirmation } from "@/app/api/internal/users/me/two-factor/lib/two-factor-row";
import { repairStuckTwoFactorAfterHandler } from "./better-auth-two-factor-sign-in-repair";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/app/api/internal/users/me/two-factor/lib/operation-lock", () => ({
  acquireTwoFactorOperationLock: vi.fn(),
}));
vi.mock("@/app/api/internal/users/me/two-factor/lib/two-factor-row", () => ({
  settleFailedConfirmation: vi.fn(),
}));

const release = vi.fn();
const stuck = { twoFactorSecret: null, backupCodes: null, twoFactor: { verified: false } };

/** A `/sign-in/email` after-hook context whose password passed, for a user with 2FA on. */
const signedIn = (path = "/sign-in/email", twoFactorEnabled = true) => {
  const user = { id: "user_1", twoFactorEnabled };
  return { ctx: { path, context: { newSession: { user, session: {} } } } as never, user };
};

beforeEach(() => {
  vi.clearAllMocks();
  prisma.user.findUnique.mockResolvedValue(stuck as never);
  vi.mocked(acquireTwoFactorOperationLock).mockResolvedValue({ status: "acquired", release });
  vi.mocked(settleFailedConfirmation).mockResolvedValue("undone");
});

describe("repairStuckTwoFactorAfterHandler", () => {
  test("turns 2FA left on over a pending setup back off, under the lock, and lets the sign-in through", async () => {
    let settle!: (outcome: "undone") => void;
    vi.mocked(settleFailedConfirmation).mockReturnValueOnce(new Promise((resolve) => (settle = resolve)));
    const { ctx, user } = signedIn();

    const repaired = repairStuckTwoFactorAfterHandler(ctx);
    await vi.waitFor(() => expect(settleFailedConfirmation).toHaveBeenCalledWith("user_1"));

    // The lock is held for as long as the undo runs.
    expect(acquireTwoFactorOperationLock).toHaveBeenCalledWith("user_1");
    expect(release).not.toHaveBeenCalled();
    settle("undone");
    await repaired;

    expect(user.twoFactorEnabled).toBe(false);
    expect(release).toHaveBeenCalledOnce();
  });

  // An SSO recovery removed the setup while a confirmation turned 2FA on: no code can pass the challenge.
  test("turns 2FA left on with no row and no old setup back off", async () => {
    prisma.user.findUnique.mockResolvedValueOnce({ ...stuck, twoFactor: null } as never);
    const { ctx, user } = signedIn();

    await repairStuckTwoFactorAfterHandler(ctx);

    expect(settleFailedConfirmation).toHaveBeenCalledWith("user_1");
    expect(user.twoFactorEnabled).toBe(false);
  });

  // Old columns beside a pending row with 2FA on are a 6.2 setup made during a mixed rollout (confirmation
  // clears abandoned ones first): a factor the owner set up, so the account fails closed at the challenge.
  test.each([
    ["an old secret", { ...stuck, twoFactorSecret: "old" }],
    ["old backup codes", { ...stuck, backupCodes: "old-codes" }],
  ])("leaves a pending setup beside %s to the challenge", async (_name, account) => {
    prisma.user.findUnique.mockResolvedValueOnce(account as never);
    const { ctx, user } = signedIn();

    await repairStuckTwoFactorAfterHandler(ctx);

    expect(acquireTwoFactorOperationLock).not.toHaveBeenCalled();
    expect(user.twoFactorEnabled).toBe(true);
  });

  // Two sign-ins read the stuck state; the first undoes it. The second must not send the user to a
  // challenge for a factor that is off now.
  test("takes the flag from the database when an overlapping sign-in undid the setup first", async () => {
    vi.mocked(settleFailedConfirmation).mockResolvedValueOnce("unchanged");
    prisma.user.findUnique
      .mockResolvedValueOnce(stuck as never)
      .mockResolvedValueOnce({ twoFactorEnabled: false } as never);
    const { ctx, user } = signedIn();

    await repairStuckTwoFactorAfterHandler(ctx);

    expect(user.twoFactorEnabled).toBe(false);
    expect(release).toHaveBeenCalledOnce();
  });

  // Whether a turn-on committed during the sign-in is unknown: the plugin must delete the password-only
  // session and ask for the second factor, whatever Better Auth read.
  test.each([true, false])(
    "a failed state read sends the sign-in to the challenge (flag read as %s), logged without its message",
    async (readAsOn) => {
      prisma.user.findUnique.mockRejectedValueOnce(new Error("connection reset for user@example.com"));
      const { ctx, user } = signedIn("/sign-in/email", readAsOn);

      await expect(repairStuckTwoFactorAfterHandler(ctx)).resolves.toBeUndefined();

      expect(user.twoFactorEnabled).toBe(true);
      expect(acquireTwoFactorOperationLock).not.toHaveBeenCalled();
      // Exactly the loggable fields: no raw error, whose message (not serialized) names the user.
      expect(logger.error).toHaveBeenCalledExactlyOnceWith(
        { errName: "Error", errStack: expect.not.stringContaining("user@example.com"), userId: "user_1" },
        "Two-factor state couldn't be read at sign-in; asking for the second factor"
      );
    }
  );

  test.each([
    ["a verified row", { ...stuck, twoFactor: { verified: true } }],
    [
      "no row beside an old setup (an account set up before 6.3)",
      { ...stuck, twoFactor: null, twoFactorSecret: "old" },
    ],
    ["no user", null],
  ])("leaves %s alone, without taking the lock", async (_name, account) => {
    prisma.user.findUnique.mockResolvedValueOnce(account as never);
    const { ctx, user } = signedIn();

    await repairStuckTwoFactorAfterHandler(ctx);

    expect(acquireTwoFactorOperationLock).not.toHaveBeenCalled();
    expect(user.twoFactorEnabled).toBe(true);
  });

  test("does nothing for another path or a failed password", async () => {
    await repairStuckTwoFactorAfterHandler(signedIn("/two-factor/verify-totp").ctx);
    await repairStuckTwoFactorAfterHandler({
      path: "/sign-in/email",
      context: { newSession: null },
    } as never);

    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  // Better Auth read the flag before the password check; a confirmation committed since then must still
  // get the sign-in a challenge, or the session would outlive the change's sign-out.
  test("raises the flag when 2FA turned on after Better Auth read it, so the plugin asks for the code", async () => {
    prisma.user.findUnique.mockResolvedValueOnce({
      twoFactorEnabled: true,
      twoFactor: { verified: true },
    } as never);
    const { ctx, user } = signedIn("/sign-in/email", false);

    await repairStuckTwoFactorAfterHandler(ctx);

    expect(user.twoFactorEnabled).toBe(true);
    expect(acquireTwoFactorOperationLock).not.toHaveBeenCalled();
  });

  test("leaves a sign-in with 2FA still off alone", async () => {
    prisma.user.findUnique.mockResolvedValueOnce({ twoFactorEnabled: false, twoFactor: null } as never);
    const { ctx, user } = signedIn("/sign-in/email", false);

    await repairStuckTwoFactorAfterHandler(ctx);

    expect(user.twoFactorEnabled).toBe(false);
    expect(acquireTwoFactorOperationLock).not.toHaveBeenCalled();
  });

  // Lowering the flag is only ever the undo's, under the lock: a read can't let a 2FA user skip the code.
  test("never lowers a flag Better Auth read as on, outside the undo", async () => {
    prisma.user.findUnique.mockResolvedValueOnce({
      twoFactorEnabled: false,
      twoFactor: { verified: true },
    } as never);
    const { ctx, user } = signedIn();

    await repairStuckTwoFactorAfterHandler(ctx);

    expect(user.twoFactorEnabled).toBe(true);
  });

  test("keeps 2FA on when a confirmation finished meanwhile", async () => {
    vi.mocked(settleFailedConfirmation).mockResolvedValueOnce("confirmed");
    prisma.user.findUnique
      .mockResolvedValueOnce(stuck as never)
      .mockResolvedValueOnce({ twoFactorEnabled: true } as never);
    const { ctx, user } = signedIn();

    await repairStuckTwoFactorAfterHandler(ctx);

    expect(user.twoFactorEnabled).toBe(true);
    expect(release).toHaveBeenCalledOnce();
  });

  test.each(["busy", "unavailable"] as const)(
    "with the lock %s, changes nothing and the sign-in goes on to the challenge",
    async (status) => {
      vi.mocked(acquireTwoFactorOperationLock).mockResolvedValueOnce({ status });
      const { ctx, user } = signedIn();

      await repairStuckTwoFactorAfterHandler(ctx);

      expect(settleFailedConfirmation).not.toHaveBeenCalled();
      expect(user.twoFactorEnabled).toBe(true);
    }
  );

  test("a failed repair never fails the sign-in; it is logged without its message and the lock released", async () => {
    vi.mocked(settleFailedConfirmation).mockRejectedValueOnce(new Error("connection reset"));
    const { ctx, user } = signedIn();

    await expect(repairStuckTwoFactorAfterHandler(ctx)).resolves.toBeUndefined();

    expect(user.twoFactorEnabled).toBe(true);
    expect(release).toHaveBeenCalledOnce();
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls[0][0])).not.toContain("connection reset");
  });
});
