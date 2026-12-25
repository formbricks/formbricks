import { user } from "./__mocks__/better-auth-account-deletion-setup";
import { APIError } from "better-auth/api";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { markInstanceSetupCompleted } from "@/lib/instance/service";
import { deleteOrganization, getOrganizationsWhereUserIsSingleOwner } from "@/lib/organization/service";
import { getIsMultiOrgEnabled } from "@/modules/ee/license-check/lib/utils";
import { sendAccountDeletedEmail } from "@/modules/email";
import { requestEmailAuditErasureBeforeUserDeletion } from "@/modules/email/lib/email-audit-maintenance";
import { queueAccountDeletionAuditEvent } from "./account-deletion-audit";
import { accountDeletionBeforeDelete } from "./better-auth-account-deletion";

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
