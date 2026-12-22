import {
  callbackCtx,
  loggerError,
  loggerWarn,
  loggerWithContext,
  provisionDecision,
} from "./__mocks__/better-auth-hooks-setup";
import { describe, expect, test, vi } from "vitest";
import { markInstanceSetupCompleted } from "@/lib/instance/service";
import { identifyPostHogPerson } from "@/lib/posthog";
import { queueAuditEventBackground } from "@/modules/ee/audit-logs/lib/handler";
import { ssoDatabaseHooks } from "./better-auth-hooks";
import { provisionSsoUserMemberships } from "./sso-provisioning";
import {
  isSsoInviteSpent,
  runWithSsoRequestContext,
  setSsoProvisioningDecision,
} from "./sso-request-context";

describe("ssoDatabaseHooks.user.create.after", () => {
  const after = ssoDatabaseHooks.user!.create!.after!;
  const before = ssoDatabaseHooks.user!.create!.before!;

  test("provisions memberships from the stashed decision", async () => {
    await runWithSsoRequestContext(async () => {
      setSsoProvisioningDecision(provisionDecision);
      await after({ id: "u1", email: "a@b.com" } as never, callbackCtx as never);
    });
    expect(provisionSsoUserMemberships).toHaveBeenCalledWith({
      userId: "u1",
      email: "a@b.com",
      provider: "openid",
      organizationId: "org-1",
      assignToDefaultTeam: false,
      signupSource: "direct",
      attributionProperties: {},
    });
    expect(identifyPostHogPerson).toHaveBeenCalledWith("u1", { email: "a@b.com", name: undefined });
  });

  test("records the instance as set up when it creates the first SSO user of a fresh instance (ENG-7313)", async () => {
    await runWithSsoRequestContext(async () => {
      setSsoProvisioningDecision({ ...provisionDecision, wasFreshInstance: true });
      await after({ id: "u1", email: "a@b.com" } as never, callbackCtx as never);
    });
    expect(markInstanceSetupCompleted).toHaveBeenCalledTimes(1);
    expect(provisionSsoUserMemberships).toHaveBeenCalled();
  });

  test("does not touch the setup marker for any other SSO sign-up", async () => {
    await runWithSsoRequestContext(async () => {
      setSsoProvisioningDecision(provisionDecision);
      await after({ id: "u1", email: "a@b.com" } as never, callbackCtx as never);
    });
    expect(markInstanceSetupCompleted).not.toHaveBeenCalled();
  });

  test("still provisions when recording the setup marker fails", async () => {
    vi.mocked(markInstanceSetupCompleted).mockRejectedValue(new Error("db down"));
    await runWithSsoRequestContext(async () => {
      setSsoProvisioningDecision({ ...provisionDecision, wasFreshInstance: true });
      await after({ id: "u1", email: "a@b.com" } as never, callbackCtx as never);
    });
    expect(loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "u1" }),
      "Failed to record that the instance is set up"
    );
    expect(provisionSsoUserMemberships).toHaveBeenCalled();
  });

  test("forwards useDefaultOrganization so the write phase find-or-creates the org (ENG-2089)", async () => {
    await runWithSsoRequestContext(async () => {
      setSsoProvisioningDecision({
        ...provisionDecision,
        organizationId: "default-org",
        useDefaultOrganization: true,
      });
      await after({ id: "u1", email: "a@b.com" } as never, callbackCtx as never);
    });
    expect(provisionSsoUserMemberships).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: "default-org", useDefaultOrganization: true })
    );
  });

  test("forwards the gate's token-validated invite to the write phase (ENG-7097)", async () => {
    const invite = { id: "inv-1", role: "manager" as const, teamIds: ["team-1"] };
    await runWithSsoRequestContext(async () => {
      setSsoProvisioningDecision({ ...provisionDecision, invite });
      await after({ id: "u1", email: "a@b.com" } as never, callbackCtx as never);
    });
    expect(provisionSsoUserMemberships).toHaveBeenCalledWith(expect.objectContaining({ invite }));
  });

  test.each([true, false])(
    "records whether provisioning spent the invite: %s (ENG-8359)",
    async (inviteSpent) => {
      vi.mocked(provisionSsoUserMemberships).mockResolvedValue({ inviteSpent });
      await runWithSsoRequestContext(async () => {
        setSsoProvisioningDecision(provisionDecision);
        await after({ id: "u1", email: "a@b.com" } as never, callbackCtx as never);
        expect(isSsoInviteSpent()).toBe(inviteSpent);
      });
    }
  );

  test("does nothing when no decision is stashed (e.g. non-SSO sign-up)", async () => {
    await runWithSsoRequestContext(() =>
      after({ id: "u1", email: "a@b.com" } as never, callbackCtx as never)
    );
    expect(provisionSsoUserMemberships).not.toHaveBeenCalled();
  });

  /**
   * ENG-2589. An account created for an address the IdP would not vouch for is the state this fix
   * allows to exist, so it has to be visible: an audit event for the security trail, and a `warn` log
   * for the self-hosters who have no audit log (it is enterprise-gated and off by default).
   */
  describe("observability for an IdP-unverified sign-up", () => {
    const runAfter = (emailVerified: boolean) =>
      runWithSsoRequestContext(async () => {
        setSsoProvisioningDecision(provisionDecision);
        await after({ id: "u1", email: "a@b.com", emailVerified } as never, callbackCtx as never);
      });

    test("emits a warn log and an audit event naming the provider", async () => {
      await runAfter(false);

      // `userId` is on the log line too: the audit event is enterprise-gated, so for a self-hoster this
      // is the only channel, and without an identifier it names no account to go and look at.
      expect(loggerWithContext).toHaveBeenCalledWith({
        source: "sso-signup",
        ssoProvider: "openid",
        userId: "u1",
        emailVerified: false,
      });
      expect(loggerWarn).toHaveBeenCalledTimes(1);
      expect(queueAuditEventBackground).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "updated",
          targetType: "user",
          userId: "u1",
          targetId: "u1",
          organizationId: "org-1",
          status: "success",
          newObject: { ssoUnverifiedSignupMarker: true, provider: "openid", emailVerified: false },
        })
      );
    });

    // A sign-up can provision no organization at all, and the audit schema takes no null there.
    test("falls back to the unknown-organization marker when none was provisioned", async () => {
      await runWithSsoRequestContext(async () => {
        setSsoProvisioningDecision({ ...provisionDecision, organizationId: null });
        await after({ id: "u1", email: "a@b.com", emailVerified: false } as never, callbackCtx as never);
      });

      expect(queueAuditEventBackground).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: "unknown" })
      );
    });

    // The verified case is the overwhelming majority; emitting for it would bury the signal. The
    // `created` event every sign-up records (ENG-2347) is a different event and is still expected.
    test("says nothing for a verified sign-up", async () => {
      await runAfter(true);

      expect(loggerWarn).not.toHaveBeenCalled();
      expect(queueAuditEventBackground).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: "updated" })
      );
    });

    test("provisions the user either way", async () => {
      await runAfter(false);

      expect(provisionSsoUserMemberships).toHaveBeenCalledTimes(1);
    });

    // A failed provisioning must not swallow the security signal: the account exists regardless.
    test("still emits the signal when provisioning throws", async () => {
      vi.mocked(provisionSsoUserMemberships).mockRejectedValueOnce(new Error("membership write failed"));

      await expect(runAfter(false)).rejects.toThrow("membership write failed");
      expect(loggerWarn).toHaveBeenCalledWith(
        "SSO sign-up created an account the identity provider did not report as verified"
      );
      expect(queueAuditEventBackground).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "updated",
          newObject: expect.objectContaining({ emailVerified: false }),
        })
      );
    });

    // Observability must never be the reason a sign-up fails: this runs post-commit, so a throw here
    // would surface as a broken callback on an account that already exists.
    test.each([
      {
        label: "throws synchronously",
        impl: () => {
          throw new Error("audit sink unavailable");
        },
      },
      // The call is not awaited, so a rejection has to be caught on the promise or it escapes the
      // try/catch entirely and lands as an unhandled rejection.
      { label: "rejects asynchronously", impl: async () => Promise.reject(new Error("audit sink down")) },
    ])("a failing audit sink that $label does not break the sign-up", async ({ impl }) => {
      vi.mocked(queueAuditEventBackground).mockImplementation(impl);

      await expect(runAfter(false)).resolves.not.toThrow();
      expect(provisionSsoUserMemberships).toHaveBeenCalledTimes(1);
    });
  });

  /**
   * ENG-2347. An SSO sign-up creates its user through these database hooks, never through the sign-up
   * route that records `created` for credential accounts, so without this an audit log's account
   * history silently missed every SSO account.
   */
  describe("the `created` audit event", () => {
    const runAfter = (decision: Parameters<typeof setSsoProvisioningDecision>[0] = provisionDecision) =>
      runWithSsoRequestContext(async () => {
        setSsoProvisioningDecision(decision);
        await after({ id: "u1", email: "a@b.com", emailVerified: true } as never, callbackCtx as never);
      });

    test("records the account creation once provisioning has run", async () => {
      await runAfter();

      expect(queueAuditEventBackground).toHaveBeenCalledTimes(1);
      expect(queueAuditEventBackground).toHaveBeenCalledWith({
        action: "created",
        targetType: "user",
        userId: "u1",
        userType: "user",
        targetId: "u1",
        organizationId: "org-1",
        status: "success",
        newObject: { id: "u1", email: "a@b.com", emailVerified: true },
      });
      expect(vi.mocked(provisionSsoUserMemberships).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(queueAuditEventBackground).mock.invocationCallOrder[0]
      );
    });

    test("falls back to the unknown-organization marker when no organization was provisioned", async () => {
      await runAfter({ ...provisionDecision, organizationId: null });

      expect(queueAuditEventBackground).toHaveBeenCalledWith(
        expect.objectContaining({ action: "created", organizationId: "unknown" })
      );
    });

    // The account exists either way (the hook runs post-commit), so it is recorded either way — as a
    // failure, matching the credential sign-up route — and the provisioning error still propagates.
    // The marker is an update to the user, so it must not reach the audit log before the user's creation.
    test("records the creation before the unverified-address marker", async () => {
      await runWithSsoRequestContext(async () => {
        setSsoProvisioningDecision(provisionDecision);
        await after({ id: "u1", email: "a@b.com", emailVerified: false } as never, callbackCtx as never);
      });

      expect(vi.mocked(queueAuditEventBackground).mock.calls.map(([event]) => event.action)).toEqual([
        "created",
        "updated",
      ]);
    });

    test("records a failure when provisioning throws, and rethrows", async () => {
      vi.mocked(provisionSsoUserMemberships).mockRejectedValueOnce(new Error("membership write failed"));

      await expect(runAfter()).rejects.toThrow("membership write failed");
      expect(queueAuditEventBackground).toHaveBeenCalledWith(
        expect.objectContaining({ action: "created", targetId: "u1", status: "failure" })
      );
    });

    test.each([
      {
        label: "throws synchronously",
        impl: () => {
          throw new Error("audit sink unavailable");
        },
      },
      { label: "rejects asynchronously", impl: async () => Promise.reject(new Error("audit sink down")) },
    ])("a failing audit sink that $label does not break the sign-up", async ({ impl }) => {
      vi.mocked(queueAuditEventBackground).mockImplementation(impl);

      await expect(runAfter()).resolves.toBeUndefined();
      expect(identifyPostHogPerson).toHaveBeenCalledTimes(1);
    });

    test("records nothing for a user creation that is not an SSO sign-up", async () => {
      await runWithSsoRequestContext(() =>
        after({ id: "u1", email: "a@b.com" } as never, { path: "/sign-up/email" } as never)
      );

      expect(queueAuditEventBackground).not.toHaveBeenCalled();
    });
  });

  test("before → after carries the decision end-to-end", async () => {
    await runWithSsoRequestContext(async () => {
      await before({ id: "u1", email: "a@b.com" } as never, callbackCtx as never);
      await after({ id: "u1", email: "a@b.com" } as never, callbackCtx as never);
    });
    expect(provisionSsoUserMemberships).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "u1", organizationId: "org-1", provider: "openid" })
    );
  });
});
