import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { APIError } from "better-auth/api";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { queueAuditEventBackground } from "@/modules/ee/audit-logs/lib/handler";
import { UNKNOWN_DATA } from "@/modules/ee/audit-logs/types/audit-log";
import {
  auditFailedAuthAfter,
  getSignInAuthMethod,
  isNewSignIn,
  recordCompletedSignIn,
  signInAuditPlugin,
} from "./better-auth-sign-in-audit";
import { finalizeSuccessfulSignIn } from "./sign-in-tracking";
import { logAuthAttempt, shouldLogAuthFailure } from "./utils";

vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEventBackground: vi.fn(),
}));

// A stable context logger, so assertions can read what the module logged.
const contextLoggerMock = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => contextLoggerMock) },
}));

vi.mock("./sign-in-tracking", () => ({
  finalizeSuccessfulSignIn: vi.fn(),
}));

vi.mock("./utils", () => ({
  logAuthAttempt: vi.fn(),
  shouldLogAuthFailure: vi.fn(),
}));

describe("getSignInAuthMethod (signedIn audit allow-list)", () => {
  test.each([
    ["/sign-in/email", "password"],
    ["/verify-email", "password"], // auto-login after email verification (ENG-1746)
    ["/two-factor/verify-totp", "password"],
    ["/two-factor/verify-backup-code", "password"],
    ["/callback/google", "sso"],
    ["/callback/azuread", "sso"],
    // Google's ID-token sign-in creates its session here; the redirect branch ends with none, and a
    // request without a session records nothing.
    ["/sign-in/social", "sso"],
  ])("audits sign-in completion %s as %s", (path, expected) => {
    expect(getSignInAuthMethod(path)).toBe(expected);
  });

  // Non-sign-in session re-issues must NOT be audited as signedIn (the [MEDIUM] fix).
  test.each([
    "/two-factor/disable",
    "/two-factor/enable",
    "/two-factor/verify-otp", // no OTP sender is configured
    "/change-password",
    "/get-session", // a refresh re-sets the session
  ])("does not audit non-sign-in path %s", (path) => {
    expect(getSignInAuthMethod(path)).toBeNull();
  });

  test("does not audit when the path is undefined (context-less session create)", () => {
    expect(getSignInAuthMethod(undefined)).toBeNull();
  });
});

const makeCtx = (overrides: {
  path?: string;
  body?: unknown;
  returned?: unknown;
}): Parameters<typeof auditFailedAuthAfter>[0] =>
  ({
    path: overrides.path,
    body: overrides.body,
    context: { returned: overrides.returned },
  }) as unknown as Parameters<typeof auditFailedAuthAfter>[0];

const unauthorized = (): APIError =>
  new APIError("UNAUTHORIZED", {
    message: "Invalid email or password",
    code: "INVALID_EMAIL_OR_PASSWORD",
  });

describe("auditFailedAuthAfter (failed-login audit)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(shouldLogAuthFailure).mockResolvedValue(true);
  });

  test("audits a rejected /sign-in/email via the hashed-identifier helper", async () => {
    await auditFailedAuthAfter(
      makeCtx({ path: "/sign-in/email", body: { email: "ada@example.com" }, returned: unauthorized() })
    );

    expect(shouldLogAuthFailure).toHaveBeenCalledWith("ada@example.com");
    // Reason derived from the returned APIError's code; never the raw email (logAuthAttempt hashes it).
    expect(logAuthAttempt).toHaveBeenCalledWith(
      "invalid_email_or_password",
      "credentials",
      "password",
      UNKNOWN_DATA,
      "ada@example.com"
    );
  });

  test("ignores non-sign-in paths (e.g. sign-up)", async () => {
    await auditFailedAuthAfter(
      makeCtx({ path: "/sign-up/email", body: { email: "ada@example.com" }, returned: unauthorized() })
    );

    expect(shouldLogAuthFailure).not.toHaveBeenCalled();
    expect(logAuthAttempt).not.toHaveBeenCalled();
  });

  test("does not audit a successful sign-in (no APIError returned)", async () => {
    await auditFailedAuthAfter(
      makeCtx({
        path: "/sign-in/email",
        body: { email: "ada@example.com" },
        returned: { token: "session-token", user: { id: "user-1" } },
      })
    );

    expect(logAuthAttempt).not.toHaveBeenCalled();
  });

  test("respects the rate-limit gate (fail-closed when Redis is unavailable)", async () => {
    vi.mocked(shouldLogAuthFailure).mockResolvedValue(false);

    await auditFailedAuthAfter(
      makeCtx({ path: "/sign-in/email", body: { email: "ada@example.com" }, returned: unauthorized() })
    );

    expect(logAuthAttempt).not.toHaveBeenCalled();
  });

  test("skips when the request body carries no email", async () => {
    await auditFailedAuthAfter(makeCtx({ path: "/sign-in/email", body: {}, returned: unauthorized() }));

    expect(shouldLogAuthFailure).not.toHaveBeenCalled();
    expect(logAuthAttempt).not.toHaveBeenCalled();
  });

  test("falls back to the HTTP status when the returned APIError carries no code", async () => {
    await auditFailedAuthAfter(
      makeCtx({
        path: "/sign-in/email",
        body: { email: "ada@example.com" },
        returned: new APIError("UNAUTHORIZED", { message: "no code field" }),
      })
    );

    // No `code` on the error body → reason derived from the status, lower-cased.
    expect(logAuthAttempt).toHaveBeenCalledWith(
      "unauthorized",
      "credentials",
      "password",
      UNKNOWN_DATA,
      "ada@example.com"
    );
  });
});

describe("recordCompletedSignIn (signedIn success audit)", () => {
  const newSession = { user: { id: "user-1", email: "ada@example.com" } };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("queues a signedIn audit for a genuine sign-in completion", async () => {
    await recordCompletedSignIn("/sign-in/email", newSession);

    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "signedIn",
        targetType: "user",
        userId: "user-1",
        targetId: "user-1",
        status: "success",
        userType: "user",
        newObject: { authMethod: "password", sessionStrategy: "database" },
      })
    );
  });

  test("refreshes lastLoginAt and captures the sign-in event from the session's own user", async () => {
    await recordCompletedSignIn("/two-factor/verify-totp", newSession);

    expect(finalizeSuccessfulSignIn).toHaveBeenCalledWith({
      userId: "user-1",
      email: "ada@example.com",
      provider: "password",
    });
  });

  test("records nothing when the request ended without a session (a pending second factor)", async () => {
    await recordCompletedSignIn("/sign-in/email", null);

    expect(queueAuditEventBackground).not.toHaveBeenCalled();
    expect(finalizeSuccessfulSignIn).not.toHaveBeenCalled();
  });

  test("records nothing for a session re-issue that is not a sign-in", async () => {
    await recordCompletedSignIn("/two-factor/disable", newSession);

    expect(queueAuditEventBackground).not.toHaveBeenCalled();
    expect(finalizeSuccessfulSignIn).not.toHaveBeenCalled();
  });

  test("never throws when sign-in tracking fails, and logs the error's name and frames but not its message", async () => {
    vi.mocked(finalizeSuccessfulSignIn).mockRejectedValueOnce(new Error("db down at ada@example.com"));

    await expect(recordCompletedSignIn("/sign-in/email", newSession)).resolves.toBeUndefined();
    expect(queueAuditEventBackground).toHaveBeenCalled();
    // Exactly these fields (ENG-7465): a raw `err` beside them would carry the message.
    expect(contextLoggerMock.error).toHaveBeenCalledWith(
      { errName: "Error", errStack: expect.stringMatching(/^\s+at /) },
      "Failed to record successful sign-in (lastLoginAt / analytics)"
    );
    expect(JSON.stringify(contextLoggerMock.error.mock.calls)).not.toContain("ada@example.com");
  });

  test("never throws when the audit queue fails, and still records the sign-in", async () => {
    vi.mocked(queueAuditEventBackground).mockRejectedValueOnce(new Error("redis down at ada@example.com"));

    await expect(recordCompletedSignIn("/sign-in/email", newSession)).resolves.toBeUndefined();
    expect(finalizeSuccessfulSignIn).toHaveBeenCalled();
    expect(contextLoggerMock.error).toHaveBeenCalledWith(
      { errName: "Error", errStack: expect.stringMatching(/^\s+at /) },
      "Failed to queue signedIn audit event"
    );
    expect(JSON.stringify(contextLoggerMock.error.mock.calls)).not.toContain("ada@example.com");
  });
});

describe("isNewSignIn", () => {
  const newSession = {
    session: { id: "s-new", token: "t-new" },
    user: { id: "user-1", email: "ada@example.com" },
  };

  test("a session the request did not arrive with is a sign-in", () => {
    expect(isNewSignIn({ path: "/sign-in/email", newSession, incomingToken: null, priorSession: null })).toBe(
      true
    );
    // Signed in elsewhere in this browser, signing in again: a new session all the same.
    expect(
      isNewSignIn({ path: "/sign-in/email", newSession, incomingToken: "t-old", priorSession: null })
    ).toBe(true);
  });

  test("a refresh of the session the request arrived with is not", () => {
    expect(
      isNewSignIn({ path: "/verify-email", newSession, incomingToken: "t-new", priorSession: null })
    ).toBe(false);
  });

  test("on the two-factor verify endpoints, a challenge is a sign-in and turning 2FA on is not", () => {
    const challenge = { path: "/two-factor/verify-totp", newSession, incomingToken: null };
    expect(isNewSignIn({ ...challenge, priorSession: null })).toBe(true);
    // Another plugin's after hook may set the new session as the request's session: still a sign-in.
    expect(isNewSignIn({ ...challenge, priorSession: { session: { id: "s-new" } } })).toBe(true);
    // A signed-in user turning 2FA on: verifyTwoFactor found their session, which is swapped.
    expect(
      isNewSignIn({
        path: "/two-factor/verify-backup-code",
        newSession,
        incomingToken: "t-old",
        priorSession: { session: { id: "s-old" } },
      })
    ).toBe(false);
  });

  test("a prior session only matters on the two-factor verify endpoints", () => {
    expect(
      isNewSignIn({
        path: "/callback/google",
        newSession,
        incomingToken: "t-old",
        priorSession: { session: { id: "s-old" } },
      })
    ).toBe(true);
  });
});

describe("signInAuditPlugin", () => {
  test("runs only on sign-in completions", () => {
    // Whichever of the plugin's after hooks matches: the test doesn't depend on their order.
    const runsOn = (path: string) => signInAuditPlugin.hooks.after.some(({ matcher }) => matcher({ path }));

    expect(runsOn("/sign-in/email")).toBe(true);
    expect(runsOn("/two-factor/verify-backup-code")).toBe(true);
    expect(runsOn("/callback/google")).toBe(true);
    expect(runsOn("/sign-in/social")).toBe(true);
    expect(runsOn("/get-session")).toBe(false);
    expect(runsOn("/two-factor/disable")).toBe(false);
  });
});

/**
 * The one sign-in path whose endpoint ends by throwing: an SSO callback redirects (`c.redirect` is an
 * `APIError`). Better Auth still runs the after hooks then, with the session the callback set, so the
 * plugin records it. This drives a real `betterAuth` instance through a whole generic-OAuth sign-in,
 * with the identity provider's token and userinfo endpoints answered by a stubbed `fetch`; if an upgrade
 * stopped running after hooks on a redirect, SSO sign-ins would silently drop out of the audit trail.
 */
describe("signInAuditPlugin — a real SSO callback that ends in a redirect (ENG-3271 contract)", () => {
  const BASE_URL = "http://localhost:3000";
  const IDP = "https://idp.example.test";

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation((input) =>
      Promise.try(() => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.startsWith(`${IDP}/token`)) {
          return Response.json({ access_token: "access", token_type: "Bearer", expires_in: 3600 });
        }
        if (url.startsWith(`${IDP}/userinfo`)) {
          // A plain OAuth provider (no discovery): the account subject is `id`, not OIDC's `sub`.
          return Response.json({
            id: "idp-user-1",
            email: "ada@example.com",
            name: "Ada",
            email_verified: true,
          });
        }
        throw new Error(`unexpected fetch ${url}`);
      })
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("records the sign-in the callback completed", async () => {
    const auth = betterAuth({
      baseURL: BASE_URL,
      secret: "eng-3271-contract-test-secret-0123456789abcdef",
      database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
      plugins: [
        genericOAuth({
          config: [
            {
              providerId: "openid",
              clientId: "contract-test",
              clientSecret: "contract-test",
              authorizationUrl: `${IDP}/authorize`,
              tokenUrl: `${IDP}/token`,
              userInfoUrl: `${IDP}/userinfo`,
              scopes: ["openid", "email"],
            },
          ],
        }),
        signInAuditPlugin,
      ],
    });

    const start = await auth.handler(
      new Request(`${BASE_URL}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL },
        body: JSON.stringify({ provider: "openid", callbackURL: "/" }),
      })
    );
    const state = new URL(((await start.json()) as { url: string }).url).searchParams.get("state");
    const cookie = start.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");

    const callback = await auth.handler(
      new Request(`${BASE_URL}/api/auth/callback/openid?state=${state}&code=authorization-code`, {
        headers: { cookie },
      })
    );

    // Anti-vacuity: the callback really signed someone in, by redirecting with a session cookie.
    expect(callback.status).toBe(302);
    expect(callback.headers.getSetCookie().some((value) => value.includes("session_token"))).toBe(true);
    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "signedIn",
        status: "success",
        newObject: { authMethod: "sso", sessionStrategy: "database" },
      })
    );
    expect(finalizeSuccessfulSignIn).toHaveBeenCalledWith(
      expect.objectContaining({ email: "ada@example.com", provider: "sso" })
    );
  });
});
