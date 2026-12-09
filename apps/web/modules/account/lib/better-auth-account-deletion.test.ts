import { APIError } from "better-auth/api";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { deleteUserOrganizationRelationships } from "@/lib/authzed/organization-membership";
import { deleteUserTeamRelationships } from "@/lib/authzed/team-workspace";
import { markInstanceSetupCompleted } from "@/lib/instance/service";
import { deleteOrganization, getOrganizationsWhereUserIsSingleOwner } from "@/lib/organization/service";
import { capturePostHogEvent } from "@/lib/posthog";
import { deleteBrevoCustomerByEmail } from "@/modules/auth/lib/brevo";
import { trackPostCommit } from "@/modules/auth/lib/post-commit-outcome";
import { getIsMultiOrgEnabled } from "@/modules/ee/license-check/lib/utils";
import { sendAccountDeletedEmail } from "@/modules/email";
import {
  activateEmailAuditErasureIntent,
  requestEmailAuditErasureBeforeUserDeletion,
} from "@/modules/email/lib/email-audit-maintenance";
import { queueAccountDeletionAuditEvent } from "./account-deletion-audit";
import {
  accountDeletionAfterDelete,
  accountDeletionAfterUserDelete,
  accountDeletionBeforeDelete,
  accountDeletionConfig,
  requireDeletionConfirmationBeforeHandler,
  settleAccountDeletionWithoutHook,
} from "./better-auth-account-deletion";

vi.mock("@formbricks/database", () => ({
  prisma: { invite: { deleteMany: vi.fn() }, user: { findUnique: vi.fn() } },
}));
vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/authzed/organization-membership", () => ({
  deleteUserOrganizationRelationships: vi.fn(),
}));
vi.mock("@/lib/authzed/team-workspace", () => ({
  deleteUserTeamRelationships: vi.fn(),
}));
vi.mock("@/lib/organization/service", () => ({
  deleteOrganization: vi.fn(),
  getOrganizationsWhereUserIsSingleOwner: vi.fn(),
}));
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: vi.fn() }));
vi.mock("@/modules/auth/lib/brevo", () => ({ deleteBrevoCustomerByEmail: vi.fn() }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsMultiOrgEnabled: vi.fn() }));
vi.mock("@/modules/email/lib/email-audit-maintenance", () => ({
  activateEmailAuditErasureIntent: vi.fn(),
  requestEmailAuditErasureBeforeUserDeletion: vi.fn(),
}));
vi.mock("@/modules/email", () => ({ sendAccountDeletedEmail: vi.fn() }));
vi.mock("./account-deletion-audit", () => ({ queueAccountDeletionAuditEvent: vi.fn() }));
vi.mock("@/lib/instance/service", () => ({ markInstanceSetupCompleted: vi.fn() }));

const user = { id: "user-1", email: "ada@example.com", name: "Ada" } as Parameters<
  typeof accountDeletionBeforeDelete
>[0];

describe("accountDeletionBeforeDelete", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.mocked(prisma.invite.deleteMany).mockResolvedValue({ count: 0 });
    vi.mocked(deleteOrganization).mockResolvedValue(true as never);
    vi.mocked(requestEmailAuditErasureBeforeUserDeletion).mockResolvedValue(undefined);
    vi.mocked(markInstanceSetupCompleted).mockResolvedValue(undefined);
  });

  // ENG-7313: the last account's deletion must never leave the instance looking fresh, even when the marker
  // write at sign-up failed.
  test("records that the instance is set up before any deletion step", async () => {
    vi.mocked(getOrganizationsWhereUserIsSingleOwner).mockResolvedValue([{ id: "org-1" }] as never);
    vi.mocked(getIsMultiOrgEnabled).mockResolvedValue(true);

    await accountDeletionBeforeDelete(user);

    expect(markInstanceSetupCompleted).toHaveBeenCalledTimes(1);
    for (const step of [
      requestEmailAuditErasureBeforeUserDeletion,
      deleteOrganization,
      prisma.invite.deleteMany,
    ]) {
      expect(vi.mocked(markInstanceSetupCompleted).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(step).mock.invocationCallOrder[0]
      );
    }
  });

  test("fails the deletion when the marker cannot be written, before deleting anything", async () => {
    vi.mocked(getOrganizationsWhereUserIsSingleOwner).mockResolvedValue([] as never);
    vi.mocked(markInstanceSetupCompleted).mockRejectedValue(new Error("db down"));

    await expect(accountDeletionBeforeDelete(user)).rejects.toThrow("db down");
    expect(requestEmailAuditErasureBeforeUserDeletion).not.toHaveBeenCalled();
    expect(prisma.invite.deleteMany).not.toHaveBeenCalled();
  });

  test("blocks deletion on a single-org instance when the user is a sole org owner", async () => {
    vi.mocked(getOrganizationsWhereUserIsSingleOwner).mockResolvedValue([{ id: "org-1" }] as never);
    vi.mocked(getIsMultiOrgEnabled).mockResolvedValue(false);

    await expect(accountDeletionBeforeDelete(user)).rejects.toBeInstanceOf(APIError);
    // records the blocked attempt as a failure-path audit before surfacing the error
    expect(queueAccountDeletionAuditEvent).toHaveBeenCalledWith({
      status: "failure",
      targetUserId: "user-1",
      oldUser: expect.objectContaining({ id: "user-1" }),
    });
    // throws before any destructive cleanup, and before the setup marker write the allowed path makes
    expect(markInstanceSetupCompleted).not.toHaveBeenCalled();
    expect(deleteOrganization).not.toHaveBeenCalled();
    expect(prisma.invite.deleteMany).not.toHaveBeenCalled();
    expect(requestEmailAuditErasureBeforeUserDeletion).not.toHaveBeenCalled();
    // a blocked deletion never reaches afterDelete, so nothing is mailed
    await vi.runAllTimersAsync();
    expect(sendAccountDeletedEmail).not.toHaveBeenCalled();
  });

  test("multi-org: deletes every sole-owner org and the creator's invites, no block", async () => {
    vi.mocked(getOrganizationsWhereUserIsSingleOwner).mockResolvedValue([
      { id: "org-1" },
      { id: "org-2" },
    ] as never);
    vi.mocked(getIsMultiOrgEnabled).mockResolvedValue(true);

    await expect(accountDeletionBeforeDelete(user)).resolves.toBeUndefined();

    expect(deleteOrganization).toHaveBeenCalledTimes(2);
    expect(deleteOrganization).toHaveBeenCalledWith("org-1");
    expect(deleteOrganization).toHaveBeenCalledWith("org-2");
    expect(prisma.invite.deleteMany).toHaveBeenCalledWith({ where: { creatorId: "user-1" } });
    expect(requestEmailAuditErasureBeforeUserDeletion).toHaveBeenCalledWith("user-1", "ada@example.com");
    expect(vi.mocked(requestEmailAuditErasureBeforeUserDeletion).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(deleteOrganization).mock.invocationCallOrder[0]
    );
  });

  test("no sole-owner orgs: skips the license check and deletes only the creator's invites", async () => {
    vi.mocked(getOrganizationsWhereUserIsSingleOwner).mockResolvedValue([] as never);

    await expect(accountDeletionBeforeDelete(user)).resolves.toBeUndefined();

    expect(getIsMultiOrgEnabled).not.toHaveBeenCalled();
    expect(deleteOrganization).not.toHaveBeenCalled();
    expect(prisma.invite.deleteMany).toHaveBeenCalledWith({ where: { creatorId: "user-1" } });
  });

  test("stops account deletion before cleanup when audit erasure cannot be prepared", async () => {
    vi.mocked(getOrganizationsWhereUserIsSingleOwner).mockResolvedValue([] as never);
    vi.mocked(requestEmailAuditErasureBeforeUserDeletion).mockRejectedValueOnce(
      new Error("audit unavailable")
    );

    await expect(accountDeletionBeforeDelete(user)).rejects.toThrow("audit unavailable");

    expect(prisma.invite.deleteMany).not.toHaveBeenCalled();
    expect(deleteOrganization).not.toHaveBeenCalled();
  });
});

describe("accountDeletionBeforeDelete deletion candidate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.invite.deleteMany).mockResolvedValue({ count: 0 });
    vi.mocked(requestEmailAuditErasureBeforeUserDeletion).mockResolvedValue(undefined);
    vi.mocked(markInstanceSetupCompleted).mockResolvedValue(undefined);
  });

  test("records the user as this request's deletion candidate once every guard has passed", async () => {
    vi.mocked(getOrganizationsWhereUserIsSingleOwner).mockResolvedValue([]);

    const outcome = await trackPostCommit(() => accountDeletionBeforeDelete(user));

    expect(outcome.deletionCandidate).toBe(user);
  });

  test("records no candidate for a deletion the sole-owner guard blocks", async () => {
    vi.mocked(getOrganizationsWhereUserIsSingleOwner).mockResolvedValue([{ id: "org-1" }] as never);
    vi.mocked(getIsMultiOrgEnabled).mockResolvedValue(false);

    const outcome = await trackPostCommit(() => accountDeletionBeforeDelete(user));

    expect(outcome.ok).toBe(false);
    expect(outcome.deletionCandidate).toBeUndefined();
  });
});

describe("settleAccountDeletionWithoutHook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.mocked(deleteBrevoCustomerByEmail).mockResolvedValue(undefined);
    vi.mocked(queueAccountDeletionAuditEvent).mockResolvedValue(undefined);
    vi.mocked(sendAccountDeletedEmail).mockResolvedValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("runs the follow-ups and reports the deletion when the user's row is gone", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);

    expect(await settleAccountDeletionWithoutHook(user)).toEqual({
      kind: "account-deletion",
      userId: "user-1",
    });

    expect(deleteBrevoCustomerByEmail).toHaveBeenCalledOnce();
    expect(queueAccountDeletionAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ status: "success", targetUserId: "user-1" })
    );
    await vi.runAllTimersAsync();
    expect(sendAccountDeletedEmail).toHaveBeenCalledOnce();
  });

  test("leaves the failure standing when the user's row is still there", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ id: "user-1" } as never);

    expect(await settleAccountDeletionWithoutHook(user)).toBeUndefined();

    expect(deleteBrevoCustomerByEmail).not.toHaveBeenCalled();
    expect(queueAccountDeletionAuditEvent).not.toHaveBeenCalled();
  });

  test("still reports the deletion when a follow-up throws, logged", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    vi.mocked(queueAccountDeletionAuditEvent).mockRejectedValue(new Error("audit down"));

    expect(await settleAccountDeletionWithoutHook(user)).toEqual({
      kind: "account-deletion",
      userId: "user-1",
    });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
      "Account deletion follow-ups failed"
    );
  });

  test("leaves the failure standing, logged, when the row can't be checked", async () => {
    vi.mocked(prisma.user.findUnique).mockRejectedValue(new Error("db down"));

    expect(await settleAccountDeletionWithoutHook(user)).toBeUndefined();

    expect(logger.error).toHaveBeenCalled();
    expect(deleteBrevoCustomerByEmail).not.toHaveBeenCalled();
  });
});

describe("accountDeletionAfterDelete", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.mocked(deleteBrevoCustomerByEmail).mockResolvedValue(undefined);
    vi.mocked(queueAccountDeletionAuditEvent).mockResolvedValue(undefined);
    vi.mocked(sendAccountDeletedEmail).mockResolvedValue(true);
  });

  test("schedules one account-deleted email to the deleted user's address without awaiting it", async () => {
    await accountDeletionAfterDelete(user);

    // queued, not sent inside the deletion request path
    expect(sendAccountDeletedEmail).not.toHaveBeenCalled();

    await vi.runAllTimersAsync();

    expect(sendAccountDeletedEmail).toHaveBeenCalledOnce();
    expect(sendAccountDeletedEmail).toHaveBeenCalledWith({ email: "ada@example.com", locale: "en-US" });
    expect(vi.mocked(activateEmailAuditErasureIntent).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(sendAccountDeletedEmail).mock.invocationCallOrder[0]
    );
  });

  test("does not wait for a slow mailer before resolving", async () => {
    vi.mocked(sendAccountDeletedEmail).mockReturnValue(new Promise(() => {}));

    await expect(accountDeletionAfterDelete(user)).resolves.toBeUndefined();
    await vi.runAllTimersAsync();

    expect(sendAccountDeletedEmail).toHaveBeenCalledOnce();
  });

  test("logs and swallows a thrown email failure", async () => {
    vi.mocked(sendAccountDeletedEmail).mockRejectedValue(new Error("smtp down"));

    await expect(accountDeletionAfterDelete(user)).resolves.toBeUndefined();
    await vi.runAllTimersAsync();

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
      "Failed to send account deletion email"
    );
  });

  test("logs and swallows an email failure thrown before the mailer returns a promise", async () => {
    vi.mocked(sendAccountDeletedEmail).mockImplementation(() => {
      throw new Error("mailer misconfigured");
    });

    await expect(accountDeletionAfterDelete(user)).resolves.toBeUndefined();
    await vi.runAllTimersAsync();

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
      "Failed to send account deletion email"
    );
  });

  test("logs an email the mailer reports as not sent", async () => {
    vi.mocked(sendAccountDeletedEmail).mockResolvedValue(false);

    await expect(accountDeletionAfterDelete(user)).resolves.toBeUndefined();
    await vi.runAllTimersAsync();

    expect(logger.warn).toHaveBeenCalledWith(
      { userId: "user-1" },
      "Account deletion email was not sent (mailer reported no delivery)"
    );
    expect(logger.error).not.toHaveBeenCalled();
  });

  test("deletes the Brevo customer and queues a success audit event with the deleted user", async () => {
    await accountDeletionAfterDelete(user);

    expect(activateEmailAuditErasureIntent).toHaveBeenCalledWith("user-1");
    expect(deleteUserOrganizationRelationships).toHaveBeenCalledWith("user-1");
    expect(deleteUserTeamRelationships).toHaveBeenCalledWith("user-1");
    expect(deleteBrevoCustomerByEmail).toHaveBeenCalledWith({ email: "ada@example.com" });
    expect(queueAccountDeletionAuditEvent).toHaveBeenCalledWith({
      oldUser: user,
      status: "success",
      targetUserId: "user-1",
    });
    expect(capturePostHogEvent).toHaveBeenCalledWith("user-1", "delete_account");
  });

  test("logs and swallows a Brevo failure, then still emits the audit event", async () => {
    vi.mocked(deleteBrevoCustomerByEmail).mockRejectedValue(new Error("brevo unreachable"));

    await expect(accountDeletionAfterDelete(user)).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalled();
    expect(queueAccountDeletionAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ status: "success", targetUserId: "user-1" })
    );
  });

  test("continues post-delete cleanup when the AuthZed cleanup unexpectedly rejects", async () => {
    vi.mocked(deleteUserOrganizationRelationships).mockRejectedValue(new Error("sensitive raw error"));

    await expect(accountDeletionAfterDelete(user)).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(
      {
        component: "authzed",
        errorCode: "authzed_internal",
        errorName: "Error",
        operation: "account_delete_organization_cleanup",
        retryable: false,
        status: "failed",
      },
      "Unexpected AuthZed projection failure after source commit"
    );
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain("sensitive raw error");
    expect(deleteBrevoCustomerByEmail).toHaveBeenCalledWith({ email: "ada@example.com" });
    expect(queueAccountDeletionAuditEvent).toHaveBeenCalledWith({
      oldUser: user,
      status: "success",
      targetUserId: "user-1",
    });
    expect(capturePostHogEvent).toHaveBeenCalledWith("user-1", "delete_account");
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("accountDeletionConfig", () => {
  test("is enabled, wires the guard, and sets no afterDelete or global delete-verification email", () => {
    expect(accountDeletionConfig.enabled).toBe(true);
    expect(accountDeletionConfig.beforeDelete).toBe(accountDeletionBeforeDelete);
    // The post-commit cleanup runs from `databaseHooks.user.delete.after` instead, so it can't run twice.
    expect("afterDelete" in accountDeletionConfig).toBe(false);
    expect("sendDeleteAccountVerification" in accountDeletionConfig).toBe(false);
  });
});

describe("accountDeletionAfterUserDelete", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(deleteBrevoCustomerByEmail).mockResolvedValue(undefined);
    vi.mocked(queueAccountDeletionAuditEvent).mockResolvedValue(undefined);
    vi.mocked(sendAccountDeletedEmail).mockResolvedValue(true);
  });

  // `isBootstrapAdmin` is declared `returned: false` in auth.ts, like here: never audited.
  const row = { ...user, isBootstrapAdmin: "marker" };
  const options = {
    user: { additionalFields: { isBootstrapAdmin: { type: "string", required: false, returned: false } } },
  } as const;
  const context = (path: string | undefined) => (path ? { path, context: { options } } : null);

  test.each(["/delete-user", "/delete-user/callback"])(
    "runs the cleanup once for %s, auditing Better Auth's user output",
    async (path) => {
      await accountDeletionAfterUserDelete(row, context(path));

      expect(deleteBrevoCustomerByEmail).toHaveBeenCalledOnce();
      expect(queueAccountDeletionAuditEvent).toHaveBeenCalledOnce();
      const { oldUser } = vi.mocked(queueAccountDeletionAuditEvent).mock.calls[0][0];
      expect(oldUser).toMatchObject({ id: user.id, email: user.email });
      expect(oldUser).not.toHaveProperty("isBootstrapAdmin");
    }
  );

  test.each([
    ["another route", "/admin/remove-user"],
    ["no request (a background sweep)", undefined],
  ])("does nothing for a deletion from %s", async (_, path) => {
    await accountDeletionAfterUserDelete(row, context(path));

    expect(deleteBrevoCustomerByEmail).not.toHaveBeenCalled();
    expect(queueAccountDeletionAuditEvent).not.toHaveBeenCalled();
  });
});

const makeDeleteCtx = (overrides: {
  path?: string;
  body?: unknown;
}): Parameters<typeof requireDeletionConfirmationBeforeHandler>[0] =>
  ({ path: overrides.path ?? "/delete-user", body: overrides.body }) as unknown as Parameters<
    typeof requireDeletionConfirmationBeforeHandler
  >[0];

describe("requireDeletionConfirmationBeforeHandler (delete-user freshAge guard)", () => {
  test("allows the request when a password is supplied", async () => {
    await expect(
      requireDeletionConfirmationBeforeHandler(makeDeleteCtx({ body: { password: "pw" } }))
    ).resolves.toBeUndefined();
  });

  test("allows the request when a deletion token is supplied", async () => {
    await expect(
      requireDeletionConfirmationBeforeHandler(makeDeleteCtx({ body: { token: "tok" } }))
    ).resolves.toBeUndefined();
  });

  test("blocks a confirmation-less delete (closes the freshAge password bypass)", async () => {
    await expect(requireDeletionConfirmationBeforeHandler(makeDeleteCtx({ body: {} }))).rejects.toThrow(
      "Password confirmation is required"
    );
  });

  test("blocks when the request has no body", async () => {
    await expect(
      requireDeletionConfirmationBeforeHandler(makeDeleteCtx({ body: undefined }))
    ).rejects.toThrow("Password confirmation is required");
  });

  test("exempts the SSO email-link callback (/delete-user/callback)", async () => {
    // SSO deletion completes via the emailed GET callback (carrying its own token), not a password —
    // the guard must let it through, or the SSO email-link flow breaks.
    await expect(
      requireDeletionConfirmationBeforeHandler(makeDeleteCtx({ path: "/delete-user/callback", body: {} }))
    ).resolves.toBeUndefined();
  });

  test("ignores non-delete-user paths", async () => {
    await expect(
      requireDeletionConfirmationBeforeHandler(makeDeleteCtx({ path: "/sign-out", body: {} }))
    ).resolves.toBeUndefined();
  });
});
