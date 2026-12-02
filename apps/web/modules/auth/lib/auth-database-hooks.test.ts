import { beforeEach, describe, expect, test, vi } from "vitest";
import { accountDeletionAfterUserDelete } from "@/modules/account/lib/better-auth-account-deletion";
import { ssoDatabaseHooks } from "@/modules/ee/sso/lib/better-auth-hooks";
import { authDatabaseHooks } from "./auth-database-hooks";
import { recordActivityOnSessionUpdate } from "./better-auth-last-active";
import { auditSignOutOnSessionDelete } from "./better-auth-observability";
import { gateSessionCreate } from "./better-auth-session-create-gate";
import { passwordResetFollowUps } from "./password-reset-follow-up-actions";

vi.mock("@/modules/account/lib/better-auth-account-deletion", () => ({
  accountDeletionAfterUserDelete: vi.fn(),
}));
vi.mock("@/modules/ee/sso/lib/better-auth-hooks", () => ({
  ssoDatabaseHooks: {
    user: { create: { before: vi.fn(), after: vi.fn() } },
    account: { create: { before: vi.fn(), after: vi.fn() } },
  },
}));
vi.mock("./better-auth-last-active", () => ({ recordActivityOnSessionUpdate: vi.fn() }));
vi.mock("./better-auth-observability", () => ({ auditSignOutOnSessionDelete: vi.fn() }));
vi.mock("./better-auth-session-create-gate", () => ({ gateSessionCreate: vi.fn() }));
vi.mock("./password-reset-follow-up-actions", () => ({ passwordResetFollowUps: vi.fn() }));

describe("authDatabaseHooks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("keeps the SSO user and account hooks, and adds deletion and reset follow-ups beside them", () => {
    expect(authDatabaseHooks.user.create).toBe(ssoDatabaseHooks.user?.create);
    expect(authDatabaseHooks.user.delete.after).toBe(accountDeletionAfterUserDelete);
    expect(authDatabaseHooks.account.create.before).toBe(ssoDatabaseHooks.account?.create?.before);
    expect(authDatabaseHooks.account.update.after).toBe(passwordResetFollowUps);
  });

  test("gates session creation, records renewals and audits sign-outs", () => {
    expect(authDatabaseHooks.session.create.before).toBe(gateSessionCreate);
    expect(authDatabaseHooks.session.update.after).toBe(recordActivityOnSessionUpdate);
    expect(authDatabaseHooks.session.delete.after).toBe(auditSignOutOnSessionDelete);
  });

  test("a created account runs the SSO after-hook first, then the reset follow-ups, with the same arguments", async () => {
    const account = { id: "acc_1" };
    const context = { path: "/reset-password" };

    await authDatabaseHooks.account.create.after(account as never, context as never);

    const ssoAfter = vi.mocked(ssoDatabaseHooks.account!.create!.after!);
    expect(ssoAfter).toHaveBeenCalledWith(account, context);
    expect(passwordResetFollowUps).toHaveBeenCalledWith(account, context);
    expect(ssoAfter.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(passwordResetFollowUps).mock.invocationCallOrder[0]
    );
  });

  test("a failing SSO after-hook stops the chain", async () => {
    vi.mocked(ssoDatabaseHooks.account!.create!.after!).mockRejectedValueOnce(new Error("provisioning"));

    await expect(authDatabaseHooks.account.create.after({} as never, null as never)).rejects.toThrow(
      "provisioning"
    );
    expect(passwordResetFollowUps).not.toHaveBeenCalled();
  });
});
