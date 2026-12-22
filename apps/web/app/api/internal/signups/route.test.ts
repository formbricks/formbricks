import {
  SUCCESS,
  acceptInvite,
  auditEvents,
  baseInput,
  constantsOverrides,
  createdUser,
  requestHeaders,
  signUp,
  validInvite,
} from "./__mocks__/route-setup";
import { cookies, headers } from "next/headers";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { PRE_LOGIN_BODY_LIMIT_BYTES } from "@/app/api/internal/lib/limits";
import { flushAfter } from "@/integration/after";
import { reconcileOrganizationMembership } from "@/lib/authzed/organization-membership";
import { reconcileTeamWorkspaceRelationships } from "@/lib/authzed/team-workspace";
import { getIsFreshInstance, markInstanceSetupCompleted } from "@/lib/instance/service";
import { createEmailToken } from "@/lib/jwt";
import { createMembership } from "@/lib/membership/service";
import { createOrganization } from "@/lib/organization/service";
import { capturePostHogEvent } from "@/lib/posthog";
import { getUserByEmail } from "@/lib/user/service";
import { auth } from "@/modules/auth/lib/auth";
import { isPasswordCompromisedError } from "@/modules/auth/lib/better-auth-hibp";
import { updateUser } from "@/modules/auth/lib/user";
import {
  InviteNoLongerValidError,
  acceptInviteInTransaction,
  resolveInviteMatch,
} from "@/modules/auth/signup/lib/invite";
import { verifyTurnstileToken } from "@/modules/auth/signup/lib/utils";
import { applyIPRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { queueAuditEvent, queueAuditEventWithoutRequest } from "@/modules/ee/audit-logs/lib/handler";
import { UNKNOWN_DATA } from "@/modules/ee/audit-logs/types/audit-log";
import { getIsMultiOrgEnabled } from "@/modules/ee/license-check/lib/utils";
import { subscribeUserToMailingList } from "@/modules/ee/mailing/lib/mailing-subscription";
import { sendInviteAcceptedEmail } from "@/modules/email";
import { createWorkspace } from "@/modules/workspaces/settings/lib/workspace";

/** Captures cookies the route sets and clears, so the response's `Set-Cookie`s can be asserted on. */
let setCookies: { name: string; value: string; options: unknown }[] = [];
let deletedCookies: string[] = [];
/** Cookies the request arrives with. */
let requestCookies: Record<string, string> = {};
const mockNextRequestData = () => {
  setCookies = [];
  deletedCookies = [];
  requestCookies = {};
  vi.mocked(headers).mockResolvedValue(requestHeaders);
  vi.mocked(cookies).mockResolvedValue({
    get: (name: string) => (name in requestCookies ? { name, value: requestCookies[name] } : undefined),
    getAll: () => Object.entries(requestCookies).map(([name, value]) => ({ name, value })),
    set: (name: string, value: string, options: unknown) => setCookies.push({ name, value, options }),
    delete: (name: string) => deletedCookies.push(name),
  } as never);
};
/** The `created` record a new account gets after the response (ENG-7094). */
const createdAuditEvents = () => vi.mocked(queueAuditEventWithoutRequest).mock.calls.map(([event]) => event);

beforeEach(() => {
  vi.resetAllMocks();
  mockNextRequestData();
  constantsOverrides.IS_FORMBRICKS_CLOUD = false;
  constantsOverrides.SIGNUP_DOMAIN_CHECK_ON_INVITES = false;
  constantsOverrides.SIGNUP_ENABLED = true;
  constantsOverrides.IS_TURNSTILE_CONFIGURED = false;
  constantsOverrides.TURNSTILE_SECRET_KEY = undefined;
  constantsOverrides.SETUP_TOKEN = undefined;
  vi.mocked(getIsFreshInstance).mockResolvedValue(true);
  vi.mocked(markInstanceSetupCompleted).mockResolvedValue(undefined);
  vi.mocked(applyIPRateLimit).mockResolvedValue({ allowed: true });
  vi.mocked(getUserByEmail).mockResolvedValue(createdUser as never);
  vi.mocked(getIsMultiOrgEnabled).mockResolvedValue(false);
  vi.mocked(isPasswordCompromisedError).mockReturnValue(false);
  vi.mocked(queueAuditEvent).mockResolvedValue(undefined);
  vi.mocked(queueAuditEventWithoutRequest).mockResolvedValue(undefined);
  vi.mocked(createEmailToken).mockReturnValue("display-token");
  // Real Better Auth resolves with the user it wrote; the route compares that id against the persisted
  // row to tell a creation from a duplicate (ENG-2091). Matching ids => "created".
  vi.mocked(auth.api.signUpEmail).mockResolvedValue({ user: createdUser } as never);
});

describe("POST /api/internal/signups — the answer and the guards around it", () => {
  test("answers { success: true } without a session", async () => {
    const response = await signUp();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(SUCCESS);
  });

  // Replaces `createEmailTokenAction`, which the form called after signing up: it looked the address up
  // and refused an unknown one, which made it a registration oracle on its own budget.
  test("carries the display token for the submitted address, minted without looking the user up", async () => {
    vi.mocked(auth.api.signUpEmail).mockResolvedValue({
      user: { ...createdUser, id: "synthetic-generated-id" },
    } as never);

    const response = await signUp();

    expect(await response.json()).toEqual(SUCCESS);
    expect(createEmailToken).toHaveBeenCalledWith("ada@example.com");
  });

  test("mints no token for a refused sign-up", async () => {
    constantsOverrides.SIGNUP_ENABLED = false;
    vi.mocked(getIsFreshInstance).mockResolvedValue(false);

    expect((await signUp()).status).toBe(422);
    expect(createEmailToken).not.toHaveBeenCalled();
  });

  test("creates no account when the token cannot be minted", async () => {
    vi.mocked(createEmailToken).mockImplementation(() => {
      throw new Error("ENCRYPTION_KEY is not set");
    });

    expect((await signUp()).status).toBe(500);
    expect(auth.api.signUpEmail).not.toHaveBeenCalled();
  });

  test("spends the client IP's sign-up budget first, and answers 429 without auditing when it is spent", async () => {
    vi.mocked(applyIPRateLimit).mockRejectedValue(
      new TooManyRequestsError("Maximum number of requests reached. Please try again later.", 60)
    );

    const response = await signUp();

    expect(applyIPRateLimit).toHaveBeenCalledWith(rateLimitConfigs.auth.signup);
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
    expect(auth.api.signUpEmail).not.toHaveBeenCalled();
    expect(queueAuditEvent).not.toHaveBeenCalled();
  });

  test("refuses a cross-site request (CSRF), though there is no session to ride", async () => {
    expect((await signUp(baseInput, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect(applyIPRateLimit).not.toHaveBeenCalled();
    expect(auth.api.signUpEmail).not.toHaveBeenCalled();
  });

  test.each([
    ["no email", { name: "Ada", password: "Password123!" }],
    ["a password too short", { ...baseInput, password: "short" }],
    ["an unknown field", { ...baseInput, role: "owner" }],
  ])("answers 400 for %s", async (_label, body) => {
    expect((await signUp(body)).status).toBe(400);
    expect(auth.api.signUpEmail).not.toHaveBeenCalled();
  });

  test(`refuses a body over ${PRE_LOGIN_BODY_LIMIT_BYTES} bytes with 413`, async () => {
    const body = JSON.stringify({ ...baseInput, name: "a".repeat(PRE_LOGIN_BODY_LIMIT_BYTES) });

    expect((await signUp(body)).status).toBe(413);
    expect(applyIPRateLimit).not.toHaveBeenCalled();
  });

  test("lets an unexpected failure through as a 500, audited as a failure", async () => {
    vi.mocked(auth.api.signUpEmail).mockRejectedValue(new Error("db down"));
    vi.mocked(getUserByEmail).mockResolvedValue(null);

    expect((await signUp()).status).toBe(500);
    expect(auditEvents()).toEqual([expect.objectContaining({ action: "created", status: "failure" })]);
  });
});

describe("POST /api/internal/signups — Turnstile", () => {
  beforeEach(() => {
    constantsOverrides.IS_TURNSTILE_CONFIGURED = true;
    constantsOverrides.TURNSTILE_SECRET_KEY = "secret";
  });

  test("verifies the token before creating the account", async () => {
    vi.mocked(verifyTurnstileToken).mockResolvedValue(true);

    expect((await signUp({ ...baseInput, turnstileToken: "token" })).status).toBe(200);
    expect(verifyTurnstileToken).toHaveBeenCalledWith("secret", "token");
  });

  test("creates no account when the token fails verification", async () => {
    vi.mocked(verifyTurnstileToken).mockResolvedValue(false);

    expect((await signUp({ ...baseInput, turnstileToken: "token" })).status).toBe(500);
    expect(auth.api.signUpEmail).not.toHaveBeenCalled();
  });

  test("answers 400 when the token is missing", async () => {
    expect((await signUp(baseInput)).status).toBe(400);
    expect(verifyTurnstileToken).not.toHaveBeenCalled();
  });
});

describe("POST /api/internal/signups — signup verification email callbackURL", () => {
  test("omits the callbackURL (BA defaults to '/') for a direct, non-invite signup", async () => {
    await signUp();

    expect(auth.api.signUpEmail).toHaveBeenCalledWith({
      body: { email: "ada@example.com", password: "Password123!", name: "Ada" },
      headers: requestHeaders,
    });
  });

  // The other half of the suppression below: a REAL creation must still be audited. Since ENG-7094 the
  // route records nothing on success and the `created` record is written after the response, once the
  // organization it belongs to exists. Without this, a bug that dropped that write would silence every
  // `created` event and no test would notice.
  test("audits a real creation after the response, with the organization it created", async () => {
    vi.mocked(getIsMultiOrgEnabled).mockResolvedValue(true);
    vi.mocked(createOrganization).mockResolvedValue({ id: "org-new", name: "Ada's Organization" } as never);
    vi.mocked(createWorkspace).mockResolvedValue({ id: "ws-new", name: "Default" } as never);

    await signUp();

    expect(auditEvents()).toEqual([]);
    expect(createdAuditEvents()).toEqual([]);

    await flushAfter();

    expect(auditEvents()).toEqual([]);
    expect(createdAuditEvents()).toEqual([
      expect.objectContaining({
        action: "created",
        targetType: "user",
        userType: "user",
        targetId: createdUser.id,
        organizationId: "org-new",
        status: "success",
        newObject: createdUser,
        apiUrl: expect.stringContaining("/api/internal/signups"),
        requestMetadata: expect.objectContaining({ ipAddress: expect.any(String) }),
      }),
    ]);
  });

  // ENG-7094: everything only a NEW account gets is slow (database round trips, an outside call), so
  // doing any of it before the response made a free address answer measurably slower than a
  // registered one.
  test("does no new-account work before the response", async () => {
    vi.mocked(getIsMultiOrgEnabled).mockResolvedValue(true);
    vi.mocked(createOrganization).mockResolvedValue({ id: "org-new", name: "Ada's Organization" } as never);
    vi.mocked(createWorkspace).mockResolvedValue({ id: "ws-new", name: "Default" } as never);

    const response = await signUp({ ...baseInput, userLocale: "de-DE" });

    expect(await response.json()).toEqual(SUCCESS);
    expect(createOrganization).not.toHaveBeenCalled();
    expect(subscribeUserToMailingList).not.toHaveBeenCalled();
    expect(updateUser).not.toHaveBeenCalled();
    expect(capturePostHogEvent).not.toHaveBeenCalled();

    await flushAfter();

    expect(createOrganization).toHaveBeenCalledTimes(1);
    expect(subscribeUserToMailingList).toHaveBeenCalledTimes(1);
    expect(updateUser).toHaveBeenCalledWith(createdUser.id, { locale: "de-DE" });
    expect(capturePostHogEvent).toHaveBeenCalledWith(
      createdUser.id,
      "user_signed_up",
      expect.objectContaining({ signup_source: "direct", invite_organization_id: null }),
      { organizationId: "org-new" }
    );
  });

  // After the response nothing would catch a throw, and the account exists either way: a failed step
  // is logged, and the steps after it still run.
  test("a provisioning failure after the response still subscribes and audits the account as a failure", async () => {
    vi.mocked(getIsMultiOrgEnabled).mockResolvedValue(true);
    vi.mocked(createOrganization).mockRejectedValue(new Error("db down"));

    const response = await signUp();
    await expect(flushAfter()).resolves.toBeUndefined();

    expect(await response.json()).toEqual(SUCCESS);
    expect(subscribeUserToMailingList).toHaveBeenCalledTimes(1);
    expect(createdAuditEvents()).toEqual([
      expect.objectContaining({ targetId: createdUser.id, organizationId: UNKNOWN_DATA, status: "failure" }),
    ]);
  });

  // The organization exists before createWorkspace/updateUser run, so a throw after it must not lose
  // the id the failure record — and the analytics group — belong to (ENG-7094).
  test("keeps the organization in the failure record when a later provisioning step throws", async () => {
    vi.mocked(getIsMultiOrgEnabled).mockResolvedValue(true);
    vi.mocked(createOrganization).mockResolvedValue({ id: "org-new", name: "Ada's Organization" } as never);
    vi.mocked(createWorkspace).mockRejectedValue(new Error("workspace insert failed"));

    const response = await signUp();
    await flushAfter();

    expect(await response.json()).toEqual(SUCCESS);
    expect(createdAuditEvents()).toEqual([
      expect.objectContaining({ targetId: createdUser.id, organizationId: "org-new", status: "failure" }),
    ]);
  });

  test("does not point the verification callback at /invite for invite signups (ENG-1527)", async () => {
    acceptInvite();

    await signUp({ ...baseInput, inviteToken: "invite-jwt-123" });

    // The invite is accepted + deleted during signup, so a /invite callback would render "Invite Not
    // Found" once the verification link is clicked.
    expect(auth.api.signUpEmail).toHaveBeenCalledWith({
      body: { email: "ada@example.com", password: "Password123!", name: "Ada" },
      headers: requestHeaders,
    });
    await flushAfter();
    expect(createdAuditEvents()).toEqual([
      expect.objectContaining({ organizationId: "org-1", status: "success" }),
    ]);
    expect(capturePostHogEvent).toHaveBeenCalledWith(
      createdUser.id,
      "user_signed_up",
      expect.objectContaining({ signup_source: "invite", invite_organization_id: "org-1" }),
      { organizationId: "org-1" }
    );
  });

  // The notice to the inviter is sent after the acceptance committed, so a failed send must not fail the
  // sign-up.
  test("completes an invite sign-up when the inviter's notice fails", async () => {
    acceptInvite();
    vi.mocked(sendInviteAcceptedEmail).mockRejectedValue(new Error("smtp unavailable"));

    const response = await signUp({ ...baseInput, inviteToken: "invite-jwt-123" });
    await flushAfter();

    expect(await response.json()).toEqual(SUCCESS);
    // Spending the invite, the membership and the copied Member attribute values commit as one (ENG-7468).
    expect(acceptInviteInTransaction).toHaveBeenCalledWith(validInvite, createdUser.id);
    expect(createMembership).not.toHaveBeenCalled();
  });

  // SpiceDB follows PostgreSQL only once the acceptance committed, for the membership and each team written.
  test("projects the accepted membership and its teams after the acceptance commits", async () => {
    acceptInvite();
    vi.mocked(acceptInviteInTransaction).mockResolvedValue({ teamIds: ["team-1"] });

    await signUp({ ...baseInput, inviteToken: "invite-jwt-123" });
    await flushAfter();

    expect(reconcileOrganizationMembership).toHaveBeenCalledWith("org-1", createdUser.id);
    expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({
      teamMemberships: [{ teamId: "team-1", userId: createdUser.id }],
    });
    expect(vi.mocked(acceptInviteInTransaction).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(reconcileOrganizationMembership).mock.invocationCallOrder[0]
    );
  });

  // An invite spent or expired between the admission check and the acceptance rolls the acceptance back,
  // granting nothing; the account is recorded as a failed provisioning.
  test("grants nothing when the invite was spent during the sign-up", async () => {
    acceptInvite();
    vi.mocked(acceptInviteInTransaction).mockRejectedValue(new InviteNoLongerValidError());

    const response = await signUp({ ...baseInput, inviteToken: "invite-jwt-123" });
    await flushAfter();

    expect(await response.json()).toEqual(SUCCESS);
    expect(reconcileOrganizationMembership).not.toHaveBeenCalled();
    expect(sendInviteAcceptedEmail).not.toHaveBeenCalled();
    expect(createdAuditEvents()).toEqual([
      expect.objectContaining({ organizationId: UNKNOWN_DATA, status: "failure" }),
    ]);
  });

  // Regression: signup-form.tsx sends `inviteToken: inviteToken ?? ""`, so an uninvited sign-up arrives
  // with an empty string. Guarding the "unusable invite" check on `!== undefined` rather than
  // truthiness rejected every public sign-up with INVITE_TOKEN_INVALID_ERROR_CODE.
  test.each(["", "   ", undefined])(
    "treats %p as no invite and completes an ordinary sign-up",
    async (inviteToken) => {
      vi.mocked(resolveInviteMatch).mockResolvedValue("missing");

      const response = await signUp({ ...baseInput, inviteToken });
      await flushAfter();

      expect(await response.json()).toEqual(SUCCESS);
      expect(auth.api.signUpEmail).toHaveBeenCalled();
      // No invite means no membership grant — the org-creation path handles it instead.
      expect(createMembership).not.toHaveBeenCalled();
    }
  );
});
