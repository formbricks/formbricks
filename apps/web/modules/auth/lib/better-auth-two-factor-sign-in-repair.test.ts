import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { acquireTwoFactorOperationLock } from "@/app/api/internal/users/me/two-factor/lib/operation-lock";
import { settleFailedConfirmation } from "@/app/api/internal/users/me/two-factor/lib/two-factor-row";
import { repairStuckTwoFactorAfterHandler } from "./better-auth-two-factor-sign-in-repair";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/database", () => ({ prisma: { user: { findUnique: vi.fn() } } }));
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
  vi.mocked(prisma.user.findUnique).mockResolvedValue(stuck as never);
  vi.mocked(acquireTwoFactorOperationLock).mockResolvedValue({ status: "acquired", release });
  vi.mocked(settleFailedConfirmation).mockResolvedValue("undone");
});

describe("repairStuckTwoFactorAfterHandler", () => {
  test("turns 2FA left on over a pending setup back off, under the lock, and lets the sign-in through", async () => {
    const { ctx, user } = signedIn();

    await repairStuckTwoFactorAfterHandler(ctx);

    expect(acquireTwoFactorOperationLock).toHaveBeenCalledWith("user_1");
    expect(settleFailedConfirmation).toHaveBeenCalledWith("user_1");
    expect(user.twoFactorEnabled).toBe(false);
    expect(release).toHaveBeenCalledOnce();
  });

  test("a failed state read never ends the sign-in: it is logged, and the challenge goes on", async () => {
    vi.mocked(prisma.user.findUnique).mockRejectedValueOnce(new Error("connection reset"));
    const { ctx, user } = signedIn();

    await expect(repairStuckTwoFactorAfterHandler(ctx)).resolves.toBeUndefined();

    expect(user.twoFactorEnabled).toBe(true);
    expect(acquireTwoFactorOperationLock).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user_1" }),
      "Stuck two-factor turn-on couldn't be repaired at sign-in"
    );
  });

  test.each([
    ["a verified row", { ...stuck, twoFactor: { verified: true } }],
    ["no row (an account set up before 6.3)", { ...stuck, twoFactor: null, twoFactorSecret: "old" }],
    ["a pending row beside an old secret", { ...stuck, twoFactorSecret: "old" }],
    ["a pending row beside old backup codes", { ...stuck, backupCodes: "old-codes" }],
    ["no user", null],
  ])("leaves %s alone, without taking the lock", async (_name, account) => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(account as never);
    const { ctx, user } = signedIn();

    await repairStuckTwoFactorAfterHandler(ctx);

    expect(acquireTwoFactorOperationLock).not.toHaveBeenCalled();
    expect(user.twoFactorEnabled).toBe(true);
  });

  test("does nothing for another path, a failed password, or 2FA off", async () => {
    await repairStuckTwoFactorAfterHandler(signedIn("/two-factor/verify-totp").ctx);
    await repairStuckTwoFactorAfterHandler({
      path: "/sign-in/email",
      context: { newSession: null },
    } as never);
    await repairStuckTwoFactorAfterHandler(signedIn("/sign-in/email", false).ctx);

    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  test("keeps 2FA on when a confirmation finished meanwhile", async () => {
    vi.mocked(settleFailedConfirmation).mockResolvedValueOnce("confirmed");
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
