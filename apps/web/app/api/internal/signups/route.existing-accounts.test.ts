import {
  SUCCESS,
  acceptInvite,
  auditEvents,
  baseInput,
  constantsOverrides,
  createdUser,
  requestHeaders,
  signUp,
} from "./__mocks__/route-setup";
import { cookies, headers } from "next/headers";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import {
  INVITE_TOKEN_INVALID_ERROR_CODE,
  PASSWORD_COMPROMISED_ERROR_CODE,
  SETUP_TOKEN_INVALID_ERROR_CODE,
  SIGNUP_DISABLED_ERROR_CODE,
  SIGNUP_EMAIL_DOMAIN_BLOCKED_ERROR_CODE,
} from "@formbricks/types/errors";
import { flushAfter } from "@/integration/after";
import { getIsFreshInstance, markInstanceSetupCompleted } from "@/lib/instance/service";
import { createEmailToken, verifyInviteToken } from "@/lib/jwt";
import { capturePostHogEvent } from "@/lib/posthog";
import { getUserByEmail } from "@/lib/user/service";
import { auth } from "@/modules/auth/lib/auth";
import { isPasswordCompromisedError } from "@/modules/auth/lib/better-auth-hibp";
import {
  SIGNUP_INTENT_COOKIE_NAME,
  SIGNUP_INTENT_COOKIE_OPTIONS,
  createSignupIntentToken,
  readSignupIntent,
} from "@/modules/auth/lib/signup-intent";
import { updateUser } from "@/modules/auth/lib/user";
import { acceptInviteInTransaction, resolveInviteMatch } from "@/modules/auth/signup/lib/invite";
import { applyIPRateLimit } from "@/modules/core/rate-limit/helpers";
import { queueAuditEvent, queueAuditEventWithoutRequest } from "@/modules/ee/audit-logs/lib/handler";
import { getIsMultiOrgEnabled } from "@/modules/ee/license-check/lib/utils";
import { subscribeUserToMailingList } from "@/modules/ee/mailing/lib/mailing-subscription";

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

const reasonOf = async (response: Response) => (await response.json()).details?.reason;
const asExistingAddress = () =>
  vi.mocked(auth.api.signUpEmail).mockResolvedValue({
    user: { ...createdUser, id: "synthetic-generated-id" },
  } as never);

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

describe("POST /api/internal/signups — signup verification email callbackURL", () => {
  // Regression: an invite binds a role in an organization to one address. Accepting it only on a valid
  // signature meant a leaked or forwarded invite link could be redeemed with any address.
  test.each(["email_mismatch", "invalid_or_expired", "verification_error", "missing"] as const)(
    "refuses to grant membership when the invite resolves as %s",
    async (inviteMatch) => {
      vi.mocked(resolveInviteMatch).mockResolvedValue(inviteMatch);
      vi.mocked(verifyInviteToken).mockReturnValue({
        inviteId: "invite-1",
        email: "someone-else@example.com",
      });

      const response = await signUp({ ...baseInput, inviteToken: "invite-jwt-123" });

      // The stable code, not just "some error": the sign-up form maps this to localized copy.
      expect(response.status).toBe(422);
      expect(await reasonOf(response)).toBe(INVITE_TOKEN_INVALID_ERROR_CODE);
      expect(acceptInviteInTransaction).not.toHaveBeenCalled();
      // Rejected before the account is written, so a bad token leaves no orphaned user behind.
      expect(auth.api.signUpEmail).not.toHaveBeenCalled();
      // A refusal is still audited, as a failure.
      expect(auditEvents()).toEqual([expect.objectContaining({ action: "created", status: "failure" })]);
    }
  );

  test("names a breached password with the code the form puts under the password field", async () => {
    vi.mocked(auth.api.signUpEmail).mockRejectedValue(new Error("compromised"));
    vi.mocked(isPasswordCompromisedError).mockReturnValue(true);

    const response = await signUp();

    expect(response.status).toBe(422);
    expect(await reasonOf(response)).toBe(PASSWORD_COMPROMISED_ERROR_CODE);
  });

  // ENG-2091: with requireEmailVerification + autoSignIn:false, Better Auth does NOT throw on a
  // duplicate — it returns 200 with a SYNTHETIC user (generated id, nothing written). The real contract
  // is pinned against the live framework in signup-duplicate-email.integration.test.ts.
  test("treats a synthetic-user response as already-existed, without post-creation side effects", async () => {
    asExistingAddress();

    const response = await signUp();
    await flushAfter();

    expect(await response.json()).toEqual(SUCCESS); // same answer as a real signup
    expect(subscribeUserToMailingList).not.toHaveBeenCalled();
    expect(updateUser).not.toHaveBeenCalled(); // no locale write on someone else's account
    expect(capturePostHogEvent).not.toHaveBeenCalled();
    // No `created` event at all for an account that was not created (S1).
    expect(queueAuditEvent).not.toHaveBeenCalled();
    expect(queueAuditEventWithoutRequest).not.toHaveBeenCalled();
    // ENG-2562: no sign-up intent cookie for this account. The caller is an unauthenticated stranger who
    // has proven nothing about an account that already exists; arming one would hand them the
    // auto-sign-in on the victim's eventual verification click.
    // ENG-7094: but a decoy of the same shape all the same, or its absence answers "is this address
    // registered?" in one request. It names no account.
    expect(setCookies).toHaveLength(1);
    expect(setCookies[0].name).toBe(SIGNUP_INTENT_COOKIE_NAME);
    expect(setCookies[0].options).toBe(SIGNUP_INTENT_COOKIE_OPTIONS);
    expect(readSignupIntent(setCookies[0].value)).toEqual({ userId: null, reason: "absent" });
  });

  // ENG-7094: the answer itself must not say which path ran — status, body, and every cookie it sets or
  // clears, which is all the caller sees besides time.
  test("answers a created and a registered address alike, cookies included", async () => {
    const observe = async () => {
      mockNextRequestData();
      requestCookies = { fb_attribution: "{}" };
      const response = await signUp();
      return {
        status: response.status,
        body: await response.json(),
        // Names and attributes. Value length is pinned against real cuid2 ids in signup-intent.test.ts;
        // the fixture's short id would differ here for that reason alone.
        set: setCookies.map((c) => ({ name: c.name, options: c.options })),
        deleted: [...deletedCookies],
      };
    };

    const created = await observe();
    asExistingAddress();
    const existing = await observe();

    expect(existing).toEqual(created);
    expect(created.set.map((c) => c.name)).toEqual([SIGNUP_INTENT_COOKIE_NAME]);
    expect(created.deleted).toEqual(["fb_attribution"]);
  });

  // A caller chooses the cookie it sends. Carrying a held cookie's account over on `already_existed`
  // would let them spend the result on the resend route — which refreshes only a cookie valid for its
  // account — and learn which path ran. So a registered address always gets a fresh decoy.
  test("replaces a held valid cookie with a decoy when the address is registered", async () => {
    asExistingAddress();
    requestCookies = { [SIGNUP_INTENT_COOKIE_NAME]: createSignupIntentToken("attackers-own-account") };

    await signUp();

    expect(setCookies).toHaveLength(1);
    expect(setCookies[0].value).not.toBe(requestCookies[SIGNUP_INTENT_COOKIE_NAME]);
    expect(readSignupIntent(setCookies[0].value)).toEqual({ userId: null, reason: "absent" });
  });

  // ENG-2562: the other half of the same rule — a real creation DOES get the cookie, with exactly the
  // attributes the server action set.
  test("issues a sign-up intent cookie bound to the created user", async () => {
    await signUp();

    expect(setCookies).toHaveLength(1);
    const [intent] = setCookies;
    expect(intent.name).toBe(SIGNUP_INTENT_COOKIE_NAME);
    expect(intent.options).toBe(SIGNUP_INTENT_COOKIE_OPTIONS);
    // Bound to this account and not readable as plaintext: assert through the reader, not the shape.
    expect(readSignupIntent(intent.value)).toEqual({ userId: createdUser.id, reason: "valid" });
  });

  // The catch branch is still live: flipping EMAIL_VERIFICATION_DISABLED / autoSignIn makes Better Auth
  // throw USER_ALREADY_EXISTS instead of answering synthetically, so both signals must classify.
  test("treats a thrown duplicate as already-existed too", async () => {
    vi.mocked(auth.api.signUpEmail).mockRejectedValue(new Error("user already exists"));

    const response = await signUp();
    await flushAfter();

    expect(await response.json()).toEqual(SUCCESS);
    expect(subscribeUserToMailingList).not.toHaveBeenCalled();
    expect(queueAuditEvent).not.toHaveBeenCalled();
    expect(queueAuditEventWithoutRequest).not.toHaveBeenCalled();
  });

  // Regression: signup/page.tsx requires a valid invite once public sign-up is closed, but the sign-up
  // itself enforced nothing — so anyone could POST it and create an account on a closed instance.
  describe("closed instance policy", () => {
    beforeEach(() => {
      constantsOverrides.SIGNUP_ENABLED = false;
      vi.mocked(getIsFreshInstance).mockResolvedValue(false);
    });

    test("rejects an uninvited signup and creates no user", async () => {
      const response = await signUp();

      expect(response.status).toBe(422);
      expect(await reasonOf(response)).toBe(SIGNUP_DISABLED_ERROR_CODE);
      expect(auth.api.signUpEmail).not.toHaveBeenCalled();
    });

    // ENG-2347: the response is the only thing the caller sees; the operator gets a log line.
    test("logs the rejection for the operator", async () => {
      await signUp();

      expect(logger.warn).toHaveBeenCalledWith(
        { layer: "sign-up-route" },
        expect.stringContaining("closed-sign-up policy")
      );
    });

    test("still allows the first administrator during fresh-instance setup", async () => {
      vi.mocked(getIsFreshInstance).mockResolvedValue(true);

      expect((await signUp()).status).toBe(200);
      expect(auth.api.signUpEmail).toHaveBeenCalled();
    });

    // ENG-7313: with SETUP_TOKEN configured, the fresh-instance exception requires the token the setup
    // form carries. The route is the only caller that can present it.
    describe("with SETUP_TOKEN configured", () => {
      const token = "0123456789abcdef-setup-token";
      beforeEach(() => {
        constantsOverrides.SETUP_TOKEN = token;
        vi.mocked(getIsFreshInstance).mockResolvedValue(true);
      });

      test("refuses a fresh-instance signup with no token and creates no user", async () => {
        const response = await signUp();

        expect(response.status).toBe(422);
        expect(await reasonOf(response)).toBe(SETUP_TOKEN_INVALID_ERROR_CODE);
        expect(auth.api.signUpEmail).not.toHaveBeenCalled();
        expect(markInstanceSetupCompleted).not.toHaveBeenCalled();
      });

      test("refuses a wrong token and creates no user", async () => {
        const response = await signUp({ ...baseInput, setupToken: "not-the-token" });

        expect(response.status).toBe(422);
        expect(await reasonOf(response)).toBe(SETUP_TOKEN_INVALID_ERROR_CODE);
        expect(auth.api.signUpEmail).not.toHaveBeenCalled();
        expect(markInstanceSetupCompleted).not.toHaveBeenCalled();
      });

      test("logs a wrong-token attempt for the operator, without the token or the address", async () => {
        await signUp({ ...baseInput, setupToken: "not-the-token" });

        expect(logger.warn).toHaveBeenCalledWith(
          { layer: "sign-up-route", reason: SETUP_TOKEN_INVALID_ERROR_CODE },
          "Rejected a fresh-instance sign-up without the correct setup token"
        );
        expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain("not-the-token");
        expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain(baseInput.email);
      });

      test("admits the right token and records the instance as set up", async () => {
        const response = await signUp({ ...baseInput, setupToken: token });

        expect(response.status).toBe(200);
        expect(auth.api.signUpEmail).toHaveBeenCalled();
        expect(markInstanceSetupCompleted).toHaveBeenCalledTimes(1);
      });

      test("does not make a closed instance fresh again", async () => {
        vi.mocked(getIsFreshInstance).mockResolvedValue(false);

        const response = await signUp({ ...baseInput, setupToken: token });

        expect(response.status).toBe(422);
        expect(await reasonOf(response)).toBe(SIGNUP_DISABLED_ERROR_CODE);
        expect(auth.api.signUpEmail).not.toHaveBeenCalled();
      });
    });

    test("still allows a signup backed by a valid matching invite", async () => {
      acceptInvite();

      expect((await signUp({ ...baseInput, inviteToken: "invite-jwt-123" })).status).toBe(200);
      await flushAfter();
      expect(acceptInviteInTransaction).toHaveBeenCalled();
    });
  });
});

describe("POST /api/internal/signups — personal email domain block (Cloud)", () => {
  const blockedUser = { ...createdUser, id: "user-2", email: "spammer@gmail.com", name: "Spammer" };
  const blockedInput = {
    name: "Spammer",
    email: "spammer@gmail.com",
    password: "Password123!",
    inviteToken: "",
  };

  beforeEach(() => {
    constantsOverrides.IS_FORMBRICKS_CLOUD = true;
    vi.mocked(getUserByEmail).mockResolvedValue(blockedUser as never);
    vi.mocked(auth.api.signUpEmail).mockResolvedValue({ user: blockedUser } as never);
  });

  test("blocks a personal-domain signup and creates no user", async () => {
    const response = await signUp(blockedInput);

    expect(response.status).toBe(422);
    expect(await reasonOf(response)).toBe(SIGNUP_EMAIL_DOMAIN_BLOCKED_ERROR_CODE);
    expect(auth.api.signUpEmail).not.toHaveBeenCalled();
  });

  test("allows a personal-domain signup backed by a valid matching invite", async () => {
    acceptInvite();

    expect((await signUp({ ...blockedInput, inviteToken: "invite-jwt-123" })).status).toBe(200);
    expect(auth.api.signUpEmail).toHaveBeenCalled();
  });

  test("blocks when the invite email does not match the signup email", async () => {
    vi.mocked(resolveInviteMatch).mockResolvedValue("email_mismatch");

    // A mismatched invite is rejected outright rather than merely losing its domain exemption, so no
    // user row is created for it either.
    const response = await signUp({ ...blockedInput, inviteToken: "invite-jwt-123" });

    expect(await reasonOf(response)).toBe(INVITE_TOKEN_INVALID_ERROR_CODE);
    expect(auth.api.signUpEmail).not.toHaveBeenCalled();
  });

  test("blocks a personal-domain invite when the kill-switch is enabled", async () => {
    constantsOverrides.SIGNUP_DOMAIN_CHECK_ON_INVITES = true;
    // The invite itself is usable; the kill-switch is what removes its domain exemption.
    vi.mocked(resolveInviteMatch).mockResolvedValue("valid");

    const response = await signUp({ ...blockedInput, inviteToken: "invite-jwt-123" });

    expect(await reasonOf(response)).toBe(SIGNUP_EMAIL_DOMAIN_BLOCKED_ERROR_CODE);
    expect(auth.api.signUpEmail).not.toHaveBeenCalled();
  });

  test("allows a company-domain signup", async () => {
    vi.mocked(getUserByEmail).mockResolvedValue({ ...blockedUser, email: "person@acme-corp.com" } as never);

    const response = await signUp({
      name: "Person",
      email: "person@acme-corp.com",
      password: "Password123!",
    });

    expect(response.status).toBe(200);
    expect(auth.api.signUpEmail).toHaveBeenCalled();
  });
});
