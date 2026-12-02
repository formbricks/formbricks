import { BetterAuthError } from "@better-auth/core/error";
import * as Sentry from "@sentry/nextjs";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { APIError } from "better-auth/api";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { queueAuditEventBackground } from "@/modules/ee/audit-logs/lib/handler";
import { UNKNOWN_DATA } from "@/modules/ee/audit-logs/types/audit-log";
import {
  auditFailedAuthAfter,
  auditPasswordReset,
  auditVerificationSessionWithheld,
  betterAuthLogger,
  getSignInAuthMethod,
  isNewSignIn,
  recordCompletedSignIn,
  recordSsoCallbackOutcome,
  recordSsoCallbackThrow,
  redactEmailsInLogMessage,
  signInAuditPlugin,
} from "./better-auth-observability";
import { runWithBetterAuthRequestContext } from "./better-auth-request-context";
import { finalizeSuccessfulSignIn } from "./sign-in-tracking";
import { SSO_PROVISIONING_REJECT_REASONS } from "./sso-provisioning-reject-reasons";
import { logAuthAttempt, shouldLogAuthFailure } from "./utils";

vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEventBackground: vi.fn(),
}));

vi.mock("@sentry/nextjs", () => ({
  captureException: vi.fn(),
}));

// Stable context-logger so the betterAuthLogger tests can assert the local log level.
const contextLoggerMock = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => contextLoggerMock) },
}));

// betterAuthLogger only captures to Sentry when SENTRY_DSN && IS_PRODUCTION; force both on for the file.
vi.mock("@/lib/constants", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/constants")>()),
  IS_PRODUCTION: true,
  SENTRY_DSN: "https://examplePublicKey@o0.ingest.sentry.io/0",
}));

vi.mock("./sign-in-tracking", () => ({
  finalizeSuccessfulSignIn: vi.fn(),
}));

vi.mock("./utils", () => ({
  logAuthAttempt: vi.fn(),
  shouldLogAuthFailure: vi.fn(),
}));

describe("redactEmailsInLogMessage (ENG-2091)", () => {
  test("strips the local part from Better Auth's duplicate-sign-up message, keeping the domain", () => {
    // The real message from better-auth's sign-up.mjs, logged at `info` on every duplicate sign-up.
    expect(
      redactEmailsInLogMessage("Sign-up attempt for existing email: alice.smith+tag@corporate.example.com")
    ).toBe("Sign-up attempt for existing email: [redacted]@corporate.example.com");
  });

  test("redacts every address in a message, not just the first", () => {
    expect(redactEmailsInLogMessage("linking a@x.com to b@y.co.uk")).toBe(
      "linking [redacted]@x.com to [redacted]@y.co.uk"
    );
  });

  // The pattern is bounded and its classes exclude the delimiter they end on, so a long run with no
  // `@` cannot cause super-linear backtracking. Kept as a test so a future "simplification" back to an
  // enumerated local-part class (which would include `.` and reintroduce the ambiguity) shows up here.
  test("stays fast on a long address-free run", () => {
    const started = performance.now();
    expect(redactEmailsInLogMessage(`${"a.b!c#d$e%f&g'".repeat(4000)}!`)).toContain("a.b!c#d");
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test("leaves messages without an address untouched and passes non-strings through", () => {
    expect(redactEmailsInLogMessage("Failed to run background task:")).toBe("Failed to run background task:");
    const err = new Error("boom");
    expect(redactEmailsInLogMessage(err)).toBe(err);
    expect(redactEmailsInLogMessage(undefined)).toBeUndefined();
  });
});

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

    // No `code` on the error body → reason derived from the status, still lower-cased and non-empty.
    const reason = vi.mocked(logAuthAttempt).mock.calls[0][0];
    expect(reason).toEqual(expect.any(String));
    expect(reason).toBe(reason.toLowerCase());
    expect(logAuthAttempt).toHaveBeenCalledWith(
      reason,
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

  test("never throws when sign-in tracking fails", async () => {
    vi.mocked(finalizeSuccessfulSignIn).mockRejectedValueOnce(new Error("db down"));

    await expect(recordCompletedSignIn("/sign-in/email", newSession)).resolves.toBeUndefined();
    expect(queueAuditEventBackground).toHaveBeenCalled();
  });

  test("never throws when the audit queue fails, and still records the sign-in", async () => {
    vi.mocked(queueAuditEventBackground).mockRejectedValueOnce(new Error("redis down"));

    await expect(recordCompletedSignIn("/sign-in/email", newSession)).resolves.toBeUndefined();
    expect(finalizeSuccessfulSignIn).toHaveBeenCalled();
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
    const [{ matcher }] = signInAuditPlugin.hooks.after;

    expect(matcher({ path: "/sign-in/email" })).toBe(true);
    expect(matcher({ path: "/two-factor/verify-backup-code" })).toBe(true);
    expect(matcher({ path: "/callback/google" })).toBe(true);
    expect(matcher({ path: "/sign-in/social" })).toBe(true);
    expect(matcher({ path: "/get-session" })).toBe(false);
    expect(matcher({ path: "/two-factor/disable" })).toBe(false);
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
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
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
    });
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

describe("auditPasswordReset (password-reset follow-up audit)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("queues an updated/user audit carrying the password-reset marker", async () => {
    await auditPasswordReset("user-1");

    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "updated",
        targetType: "user",
        userId: "user-1",
        targetId: "user-1",
        status: "success",
        userType: "user",
        newObject: { passwordResetMarker: true },
      })
    );
  });

  test("never throws when the audit queue fails, and logs the error's name and frames but not its message", async () => {
    vi.mocked(queueAuditEventBackground).mockRejectedValueOnce(new Error("redis down at user@example.com"));

    await expect(auditPasswordReset("user-1")).resolves.toBeUndefined();
    expect(contextLoggerMock.error).toHaveBeenCalledWith(
      expect.objectContaining({ errName: "Error", errStack: expect.any(String) }),
      "Failed to queue password-reset audit event"
    );
    expect(JSON.stringify(contextLoggerMock.error.mock.calls)).not.toContain("user@example.com");
  });
});

describe("auditVerificationSessionWithheld (ENG-2562)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // The reason is the payload's reason for existing: `absent` is the ordinary cross-device click or a
  // mail-scanner prefetch, while `other_user` is a valid intent cookie naming a different account. Both
  // reach this event, and without the reason recorded the distinction cannot be recovered afterwards.
  test.each(["absent", "invalid", "other_user", "grant_failed"])(
    "queues an updated/user audit carrying the withheld marker and the reason %s",
    async (reason) => {
      await auditVerificationSessionWithheld("user-1", reason);

      expect(queueAuditEventBackground).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "updated",
          targetType: "user",
          userId: "user-1",
          targetId: "user-1",
          status: "success",
          userType: "user",
          newObject: { verificationSessionWithheldMarker: true, reason },
        })
      );
    }
  );

  // The caller runs inside a verification request that has already flipped `emailVerified`, so a throw
  // out of the audit would 500 a link that verified the user.
  test("never throws when the audit queue fails", async () => {
    vi.mocked(queueAuditEventBackground).mockRejectedValueOnce(new Error("redis down"));

    await expect(auditVerificationSessionWithheld("user-1", "absent")).resolves.toBeUndefined();
  });
});

describe("betterAuthLogger (Sentry capture gating, ENG-2037)", () => {
  // Optional on the BetterAuthOptions["logger"] type, but always defined here.
  const log = betterAuthLogger.log!;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Better Auth logs handled OAuth rejections as a bare string code (redirectOnError) — the top Sentry
  // noise source (FORMBRICKS-16Q). These must NOT be captured, only logged locally.
  test.each(["account_not_linked", "unable_to_create_user", "unable_to_get_user_info", "email_not_found"])(
    "does not capture the handled OAuth rejection code %s",
    (code) => {
      log("error", code);

      expect(Sentry.captureException).not.toHaveBeenCalled();
      // The rejection is still visible in the application log.
      expect(contextLoggerMock.error).toHaveBeenCalledWith(code);
    }
  );

  test("does not capture a client-facing APIError (handled 4xx, e.g. FAILED_TO_CREATE_USER)", () => {
    const apiError = new APIError("UNPROCESSABLE_ENTITY", {
      message: "Failed to create user",
      code: "FAILED_TO_CREATE_USER",
    });

    // BA logs this as ("Failed to create user", apiError) on the credential path.
    log("error", "Failed to create user", apiError);

    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect(contextLoggerMock.error).toHaveBeenCalledWith({ errorType: "Error" }, "Failed to create user");
  });

  test("captures a genuine internal fault passed as a trailing arg (DB/adapter error)", () => {
    const dbError = new Error("Better auth was unable to query your database");

    log("error", "Better auth was unable to query your database.\nError: ", dbError);

    // Outside the HTTP handler there is no request context, so the endpoint tags are absent — the
    // capture still happens, which is what keeps `auth.api.*` faults reportable (ENG-2259).
    expect(Sentry.captureException).toHaveBeenCalledWith(dbError, {
      tags: { component: "better-auth" },
    });
  });

  test("captures the deadlock DriverAdapterError so the ENG-2038 signal stays visible", () => {
    // A non-APIError Error must still reach Sentry — this is the signal we watch post-deploy.
    const deadlock = new Error("deadlock detected");

    // Better Auth types `message` as string, but some of its sites pass the Error itself as the
    // message (see betterAuthLogger's cause lookup) — this test exercises exactly that path.
    log("error", deadlock as unknown as string);

    expect(Sentry.captureException).toHaveBeenCalledWith(deadlock, {
      tags: { component: "better-auth" },
    });
  });

  test("warn-level logs are never captured", () => {
    log("warn", "account isn't linked");

    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect(contextLoggerMock.warn).toHaveBeenCalledWith("account isn't linked");
  });

  test("preserves only an allowlisted warn-level error summary in application logs", () => {
    const dbError = Object.assign(new Error("Connection for admin@example.com included token-secret"), {
      code: "P1001",
      databaseUrl: "postgres://user:password-secret@db.example.com/formbricks",
    });
    dbError.stack = "Error: stack-secret";

    log("warn", "OAuth resource seed for admin@example.com failed", dbError);

    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect(contextLoggerMock.warn).toHaveBeenCalledWith(
      { errorType: "Error", errorCode: "P1001" },
      "OAuth resource seed for [redacted]@example.com failed"
    );
    expect(JSON.stringify(contextLoggerMock.warn.mock.calls)).not.toMatch(
      /token-secret|password-secret|stack-secret/
    );
  });

  /**
   * ENG-2779: self-hosters have no Sentry, so the application log is their only copy of an auth fault.
   * The error branch carries the same allowlisted summary the warn branch does, never the raw Error.
   */
  test("preserves only an allowlisted error-level error summary in application logs", () => {
    const dbError = Object.assign(new Error("Connection for admin@example.com included token-secret"), {
      code: "P1001",
      databaseUrl: "postgres://user:password-secret@db.example.com/formbricks",
    });
    dbError.stack = "Error: stack-secret";

    log("error", "Better auth was unable to query admin@example.com's account", dbError);

    expect(contextLoggerMock.error).toHaveBeenCalledWith(
      { errorType: "Error", errorCode: "P1001" },
      "Better auth was unable to query [redacted]@example.com's account"
    );
    expect(JSON.stringify(contextLoggerMock.error.mock.calls)).not.toMatch(
      /token-secret|password-secret|stack-secret/
    );
  });

  test("keeps the error type of a recognised fault and reduces any other to Error", () => {
    log("error", "TypeError", new TypeError("Cannot read properties of null (reading 'id')"));
    log("error", "Failed to create user", new APIError("UNPROCESSABLE_ENTITY", { message: "nope" }));

    expect(contextLoggerMock.error).toHaveBeenNthCalledWith(1, { errorType: "TypeError" }, "TypeError");
    expect(contextLoggerMock.error).toHaveBeenNthCalledWith(
      2,
      { errorType: "Error" },
      "Failed to create user"
    );
  });

  test("an error passed as the message itself is logged under a fixed label, not stringified", () => {
    const deadlock = new Error("deadlock detected for admin@example.com");

    log("error", deadlock as unknown as string);

    expect(contextLoggerMock.error).toHaveBeenCalledWith({ errorType: "Error" }, "Better Auth error");
  });

  test("info/debug-level logs go to info and are never captured", () => {
    log("info", "some info");

    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect(contextLoggerMock.info).toHaveBeenCalledWith("some info");
  });
});

/**
 * ENG-2471: `BetterAuthError: State mismatch: verification not found` cleared the ENG-2037 gate and
 * paged — 52 events in 14 days. It is a third shape ENG-2037 never enumerated: not a bare string code,
 * not an `APIError`, but a `StateError extends BetterAuthError` carrying a stable `code`.
 *
 * Mirrors the real shape rather than importing it: `StateError` is internal to
 * `better-auth/dist/state.mjs`, and it extends `BetterAuthError` adding only `code`/`details`/`errorURL`
 * — so a subclass carrying `code` is exactly what the gate sees. The codes below are the five that
 * module throws, read from its throw sites.
 */
class StateErrorLike extends BetterAuthError {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

describe("betterAuthLogger — OAuth state errors (ENG-2471)", () => {
  const log = betterAuthLogger.log!;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Client- or timing-caused: the verification record was purged or already consumed, or the parsed
  // state is past its `expiresAt`. Nothing to act on, so these must not page.
  test.each([
    ["state_mismatch", "State mismatch: verification not found"],
    // Cookie-branch message, kept as a label only: the code is what the gate reads, and this variant
    // is unreachable on our database strategy.
    ["state_mismatch", "State mismatch: auth state cookie not found"],
    ["state_mismatch", "Invalid state: request expired"],
  ])("does not capture the client-caused %s (%s)", (code, message) => {
    const stateError = new StateErrorLike(message, code);

    log("error", message, stateError);

    expect(Sentry.captureException).not.toHaveBeenCalled();
    // Still visible in the application log — suppression is Sentry-only. A burst of these is how a
    // Redis eviction would present, since verification records live in Redis only.
    expect(contextLoggerMock.error).toHaveBeenCalledWith({ errorType: "Error" }, message);
  });

  /**
   * The other four codes stay captured, and each for its own reason:
   * - `state_generation_error` — the adapter could not write the verification row: a real fault.
   * - `state_security_mismatch` — the state does not match the stored one, OR the signed state cookie
   *   fails verification. That second half is where a cross-replica `BETTER_AUTH_SECRET` divergence
   *   surfaces (a real outage) and also where the benign 5–10 minute cookie-expiry case lands, so it is
   *   mixed and ENG-2471 defers judging it until the ENG-2259 `auth.path` tag has sized the split.
   * - `state_invalid` — cookie-branch only, so unreachable on this configuration. Kept because
   *   suppressing a code that never fires buys nothing.
   * - `state_not_found` — a defensive entry rather than a live one. Verified against 1.7.0 that the
   *   callback route short-circuits a missing `state` before any `StateError` is thrown, and logs it
   *   with the OAuth `error` query param rather than an `Error` — so it reaches neither this gate nor
   *   Sentry, and the assertion below is a contract for a shape the callback route does not currently
   *   produce. Kept captured so that if upstream ever does route it through as a real `StateError`, it
   *   pages instead of being dropped by a stale allow-list.
   */
  test.each([
    ["state_generation_error", "Unable to create verification"],
    ["state_invalid", "State invalid: Failed to decrypt or parse auth state"],
    ["state_security_mismatch", "State mismatch: OAuth state parameter does not match stored state"],
    ["state_not_found", "State not found in OAuth callback"],
  ])("still captures %s", (code, message) => {
    const stateError = new StateErrorLike(message, code);

    log("error", message, stateError);

    expect(Sentry.captureException).toHaveBeenCalledWith(stateError, {
      tags: { component: "better-auth" },
    });
  });

  /**
   * The log field is the whole justification for suppressing anything: a suppressed event survives only
   * in the application log, so it has to be queryable by the same value that suppressed it. Without this
   * test the field can be deleted and the suite stays green — verified, it did.
   *
   * Recorded for captured codes too, so one query covers the class rather than only its quiet half.
   */
  test.each([
    ["state_mismatch", "suppressed"],
    ["state_security_mismatch", "captured"],
  ])("records %s on the log context (%s)", (code) => {
    log("error", "State mismatch", new StateErrorLike("State mismatch", code));

    expect(logger.withContext).toHaveBeenCalledWith({
      source: "better-auth",
      stateErrorCode: code,
    });
  });

  // The raw `state` is a single-use credential for the in-flight flow and lives on the error's
  // `details`. Only the code is ever read, so it cannot reach the log through this path.
  test("never puts the raw state value on the log context", () => {
    const stateError = new StateErrorLike("State mismatch: verification not found", "state_mismatch");
    Object.assign(stateError, { details: { state: "super-secret-state-value" } });

    log("error", "State mismatch: verification not found", stateError);

    // Anchor the negative: an empty `mock.calls` stringifies to "[]", which contains no secret, so
    // without this the assertion would hold even if nothing were ever logged.
    expect(logger.withContext).toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(logger.withContext).mock.calls)).not.toContain(
      "super-secret-state-value"
    );
  });

  /**
   * ENG-6692: `state_security_mismatch` ("State not persisted correctly") is four causes behind one throw,
   * and one of them, a secret split across replicas, is a security-control failure. The route diagnoses
   * the callback's state cookie into the request context; the capture has to carry it, or FORMBRICKS-17B
   * stays one undivided issue. A tag, not a fingerprint, so the issue stays one issue with a facet.
   */
  test("tags a state_security_mismatch capture with the state cookie diagnosis", () => {
    const stateError = new StateErrorLike(
      "State mismatch: State not persisted correctly",
      "state_security_mismatch"
    );

    runWithBetterAuthRequestContext(
      { path: "/callback/*", method: "GET", oauthStateCookie: "signature_invalid" },
      () => log("error", "Failed to parse state", stateError)
    );

    expect(Sentry.captureException).toHaveBeenCalledWith(stateError, {
      tags: {
        component: "better-auth",
        "auth.path": "/callback/*",
        "http.method": "GET",
        "auth.state_cookie": "signature_invalid",
      },
    });
  });

  // Self-hosters have no Sentry, and the suppressed `state_mismatch` survives only in the log, so the
  // diagnosis has to reach the log context on every state error, captured or not.
  test.each(["state_security_mismatch", "state_mismatch"])(
    "puts the state cookie diagnosis on the log context of %s",
    (code) => {
      runWithBetterAuthRequestContext(
        { path: "/callback/*", method: "GET", oauthStateCookie: "absent" },
        () => log("error", "Failed to parse state", new StateErrorLike("State mismatch", code))
      );

      expect(logger.withContext).toHaveBeenCalledWith({
        source: "better-auth",
        authPath: "/callback/*",
        httpMethod: "GET",
        stateErrorCode: code,
        oauthStateCookie: "absent",
      });
    }
  );

  // The diagnosis describes the state cookie, so it means nothing on an unrelated fault that happens to
  // be raised during a callback (a database error while linking the account, say).
  test("leaves the diagnosis off a fault that is not a state error", () => {
    const fault = new TypeError("Cannot read properties of null (reading 'id')");

    runWithBetterAuthRequestContext({ path: "/callback/*", method: "GET", oauthStateCookie: "matches" }, () =>
      log("error", "TypeError", fault)
    );

    expect(Sentry.captureException).toHaveBeenCalledWith(fault, {
      tags: { component: "better-auth", "auth.path": "/callback/*", "http.method": "GET" },
    });
    expect(logger.withContext).toHaveBeenCalledWith({
      source: "better-auth",
      authPath: "/callback/*",
      httpMethod: "GET",
    });
  });

  // The gate fails CLOSED: anything it cannot positively identify as THE one suppressed code
  // (`state_mismatch`) is still captured. A wrong answer should add noise, never silence a fault.
  test("captures a BetterAuthError carrying no code", () => {
    const bare = new BetterAuthError("something upstream broke");

    log("error", "something upstream broke", bare);

    expect(Sentry.captureException).toHaveBeenCalledWith(bare, {
      tags: { component: "better-auth" },
    });
  });

  test("captures a look-alike that is not a BetterAuthError, even with a suppressed code", () => {
    const impostor = Object.assign(new Error("State mismatch: verification not found"), {
      name: "BetterAuthError",
      code: "state_mismatch",
    });

    log("error", "State mismatch: verification not found", impostor);

    expect(Sentry.captureException).toHaveBeenCalledWith(impostor, {
      tags: { component: "better-auth" },
    });
  });
});

/**
 * The contract test for the gate above, and the reason the `StateErrorLike` tests are not enough on
 * their own: they assert against a stand-in we define here, so they would keep passing if the REAL
 * `StateError` stopped satisfying the gate. `StateError` is internal to `better-auth/dist/state.mjs`
 * and cannot be imported, so the only way to bind the real shape is to make Better Auth throw one.
 *
 * This drives a real `betterAuth` instance — configured with `betterAuthLogger` itself, so the whole
 * production path runs — at an OAuth callback carrying a `state` with no verification record. That is
 * exactly the reported failure (`State mismatch: verification not found`, FORMBRICKS-16G). If a future
 * upgrade renames the code, changes the class, or stops routing it through the logger, this fails.
 */
describe("betterAuthLogger — the real Better Auth StateError (ENG-2471 contract)", () => {
  const BASE_URL = "http://localhost:3000";

  beforeEach(() => {
    vi.clearAllMocks();
  });

  const provokeStateMismatch = async (): Promise<void> => {
    const auth = betterAuth({
      baseURL: BASE_URL,
      secret: "eng-2471-contract-test-secret-0123456789abcdef",
      // memoryAdapter declares its models up front; an empty `verification` table is the point — the
      // state below resolves to no record, which is what throws.
      database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
      logger: betterAuthLogger,
      socialProviders: { google: { clientId: "contract-test", clientSecret: "contract-test" } },
    });

    await auth.handler(
      new Request(`${BASE_URL}/api/auth/callback/google?state=no-such-state&code=irrelevant`)
    );
  };

  test("is logged, so this suite is exercising the path at all", async () => {
    await provokeStateMismatch();

    // Anti-vacuity: if Better Auth stopped routing this through our logger, the assertion below would
    // pass for the wrong reason — nothing captured because nothing happened.
    expect(contextLoggerMock.error).toHaveBeenCalled();
  });

  // Pins the exact shape the gate depends on, so an upstream rename fails here loudly instead of
  // quietly restoring the noise. Uses a capturing logger rather than `betterAuthLogger`, because the
  // production logger deliberately forwards only the message to our logger, not the Error.
  test("is a BetterAuthError carrying code state_mismatch", async () => {
    const seen: unknown[] = [];
    const auth = betterAuth({
      baseURL: BASE_URL,
      secret: "eng-2471-contract-test-secret-0123456789abcdef",
      database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
      logger: { level: "error", log: (_level, _message, ...args) => seen.push(...args) },
      socialProviders: { google: { clientId: "contract-test", clientSecret: "contract-test" } },
    });

    await auth.handler(
      new Request(`${BASE_URL}/api/auth/callback/google?state=no-such-state&code=irrelevant`)
    );

    const stateError = seen.find((arg): arg is Error & { code?: unknown } => arg instanceof BetterAuthError);
    expect(stateError).toBeDefined();
    expect(stateError?.name).toBe("BetterAuthError");
    expect(stateError?.code).toBe("state_mismatch");
  });

  test("is NOT captured to Sentry", async () => {
    await provokeStateMismatch();

    expect(contextLoggerMock.error).toHaveBeenCalled();
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });
});

// ENG-2259: Better Auth's router logs a non-APIError as `(e.name, e)` and drops the endpoint, so the
// capture arrived with no transaction, URL or route and FORMBRICKS-183 could not be triaged at all.
// The request context supplies the endpoint; these cases pin that it reaches Sentry AND the local log,
// and that its absence degrades rather than breaking the capture.
describe("betterAuthLogger (request-path tagging, ENG-2259)", () => {
  const log = betterAuthLogger.log!;
  const fault = () => new TypeError("Cannot read properties of null (reading 'id')");

  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("tags the capture with the endpoint label and method", () => {
    const cause = fault();

    runWithBetterAuthRequestContext({ path: "/oauth2/userinfo", method: "GET" }, () => {
      log("error", "TypeError", cause);
    });

    expect(Sentry.captureException).toHaveBeenCalledWith(cause, {
      tags: { component: "better-auth", "auth.path": "/oauth2/userinfo", "http.method": "GET" },
    });
  });

  test("puts the endpoint in the local log context too, for self-hosters with no Sentry", () => {
    runWithBetterAuthRequestContext({ path: "/sign-in/email", method: "POST" }, () => {
      log("error", "TypeError", fault());
    });

    // `httpMethod`, not `authMethod`: the latter already means the authentication method
    // (password / sso) in this very file's sign-in audit, and overloading it would mix HTTP verbs
    // into a field self-hosters query for auth methods.
    expect(logger.withContext).toHaveBeenCalledWith({
      source: "better-auth",
      authPath: "/sign-in/email",
      httpMethod: "POST",
    });
  });

  test("still captures, untagged, when there is no request context", () => {
    const cause = fault();

    log("error", "TypeError", cause);

    expect(Sentry.captureException).toHaveBeenCalledWith(cause, {
      tags: { component: "better-auth" },
    });
    // An untagged capture is itself diagnostic: it means the throw did not come through auth.handler.
    // Array form, not `"tags.auth.path"`: vitest reads a dotted string as a property PATH, so it would
    // look for `tags` → `auth` → `path`, a nesting that never exists, and pass whether or not the tag
    // is set. The key is flat — `tags["auth.path"]` — and only the array form escapes the dot.
    const [, captureContext] = vi.mocked(Sentry.captureException).mock.calls[0];
    expect(captureContext).not.toHaveProperty(["tags", "auth.path"]);
    expect(logger.withContext).toHaveBeenCalledWith({ source: "better-auth" });
  });

  test("never forwards the Better Auth message to Sentry, only tags", () => {
    // `redactEmailsInLogMessage` strips emails and nothing else, so a message string is not a safe
    // Sentry payload — a plugin logging a token in one would forward it verbatim. The capture stays
    // `Error` + bounded tags, which is what keeps the module header's claim true.
    runWithBetterAuthRequestContext({ path: "/sign-in/email", method: "POST" }, () => {
      log("error", "failure for reset token faketokenfaketokenfaketoken00001", fault());
    });

    const [, captureContext] = vi.mocked(Sentry.captureException).mock.calls[0];
    expect(captureContext).not.toHaveProperty("extra");
    expect(JSON.stringify(captureContext)).not.toContain("faketokenfaketokenfaketoken00001");
  });

  test("does not tag a handled APIError into Sentry — the ENG-2037 gate still wins", () => {
    runWithBetterAuthRequestContext({ path: "/sign-in/email", method: "POST" }, () => {
      log("error", "Invalid email or password", new APIError("UNAUTHORIZED", { message: "nope" }));
    });

    expect(Sentry.captureException).not.toHaveBeenCalled();
  });
});

/**
 * ENG-2551: the SSO callback outcome signal. Its whole purpose is to be alertable, so the tests are
 * about the *field values* an alert would key on, not about the human-readable message.
 *
 * The motivating incident is ENG-2750, where 100% of Cloud Microsoft sign-ins failed for ~18 hours
 * and produced no Sentry event at all — Better Auth logs that failure as a bare message with no
 * `Error`, so the capture gate above never sees anything. Hence a signal keyed on the outcome.
 */
describe("recordSsoCallbackOutcome (ENG-2551)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const redirect = (location: string, status = 302) => new Response(null, { status, headers: { location } });

  /**
   * A completed sign-in, which Better Auth marks by minting the session cookie. Success is asserted
   * through that rather than through the redirect target: `getSsoReturnToUrl` preserves the caller's
   * query string, so a legitimate `callbackURL` can carry `?error=…` of its own.
   */
  const signedInRedirect = (location: string) => {
    const response = new Response(null, { status: 302, headers: { location } });
    response.headers.append("set-cookie", "__Secure-formbricks.session_token=abc; Path=/; HttpOnly");
    return response;
  };

  const contextOf = () => vi.mocked(logger.withContext).mock.calls[0]?.[0];

  test.each([
    ["the Better Auth path", "https://app.test/api/auth/callback/azuread"],
    ["the pinned legacy path", "https://app.test/api/auth/oauth2/callback/azuread"],
    ["a trailing slash", "https://app.test/api/auth/callback/azuread/"],
  ])("records a failed callback on %s", (_label, url) => {
    recordSsoCallbackOutcome(url, redirect("https://app.test/auth/login?error=unable_to_get_user_info"));

    expect(contextOf()).toEqual({
      source: "sso-callback",
      ssoCallbackOutcome: "failure",
      ssoProvider: "azuread",
      ssoCallbackReason: "unable_to_get_user_info",
    });
    expect(contextLoggerMock.warn).toHaveBeenCalledWith("SSO callback failed");
  });

  test("records a successful callback, so the alert can key on a ratio", () => {
    recordSsoCallbackOutcome("https://app.test/api/auth/callback/openid", signedInRedirect("/"));

    expect(contextOf()).toEqual({
      source: "sso-callback",
      ssoCallbackOutcome: "success",
      ssoProvider: "openid",
    });
    expect(contextLoggerMock.info).toHaveBeenCalledWith("SSO callback succeeded");
    expect(contextLoggerMock.warn).not.toHaveBeenCalled();
  });

  /**
   * The two failure shapes that do not redirect, and the reason this reads the response rather than
   * hooking an error path: the SSO licence gate answers 403 and an unhandled fault answers 500.
   * Neither throws where an error hook would see it.
   */
  test.each([
    [403, "http_403"],
    [500, "http_500"],
  ])("treats a %i on the callback as a failure", (status, reason) => {
    recordSsoCallbackOutcome("https://app.test/api/auth/callback/saml", new Response(null, { status }));

    expect(contextOf()).toMatchObject({ ssoCallbackOutcome: "failure", ssoCallbackReason: reason });
  });

  // Cardinality guard: anyone can request `/api/auth/callback/<anything>`, and a log field an
  // outsider can fill with unbounded distinct values is a log field no alert can group on.
  test.each([
    ["an unregistered provider id", "https://app.test/api/auth/callback/not-a-provider"],
    ["a very long segment", `https://app.test/api/auth/callback/${"a".repeat(300)}`],
  ])("buckets %s to unknown", (_label, url) => {
    recordSsoCallbackOutcome(url, redirect("/"));

    expect(contextOf()).toMatchObject({ ssoProvider: "unknown" });
  });

  /**
   * The reason needs the same protection as the provider, and the reason is easy to miss: Better Auth
   * **echoes the inbound `error` query parameter** into its redirect (`callback.mjs`,
   * `if (error) redirectOnError(error, error_description)`). Anyone can get a parseable `state` by
   * starting a sign-in, then call the callback with `&error=<anything>` — so without an allow-list an
   * outsider both inflates this field's cardinality and can forge a specific reason to disguise a
   * real outage. A charset regex would not help: it bounds the shape, not the number of values.
   */
  test.each([
    ["a plausible but unknown code", "totally_made_up_code"],
    ["a forged real-looking code", "state_mismatch_2"],
    ["markup", "%3Cscript%3E+injected"],
  ])("buckets %s to other", (_label, injected) => {
    recordSsoCallbackOutcome(
      "https://app.test/api/auth/callback/google",
      redirect(`https://app.test/auth/login?error=${injected}`)
    );

    expect(contextOf()).toMatchObject({ ssoCallbackReason: "other" });
  });

  /**
   * ENG-2882. The provisioning gate's reject reasons reach this field as the `?error=` code Better
   * Auth redirects with, and before this they were absent from the allow-list, so the entire class —
   * ~36 rejected SSO sign-ups a day — logged as `other`. That is indistinguishable from an outsider
   * probing the callback with a junk `error`, and it is what made "are these rejections correct?"
   * unanswerable: a personal-email block working exactly as designed and a misconfigured instance
   * refusing every new user produced the same log line.
   *
   * Driven off the exported list rather than a copy, so a reason added to the gate without being
   * classified fails here instead of silently rejoining the `other` bucket.
   */
  test.each(SSO_PROVISIONING_REJECT_REASONS)("records the provisioning reject reason %s", (reason) => {
    recordSsoCallbackOutcome(
      "https://app.test/api/auth/callback/google",
      redirect(`https://app.test/auth/login?error=${reason}`)
    );

    expect(contextOf()).toMatchObject({ ssoCallbackOutcome: "failure", ssoCallbackReason: reason });
  });

  test.each([
    ["Better Auth's own callback code", "unable_to_get_user_info"],
    ["a StateError code", "state_mismatch"],
    ["a code this app emits", "account_not_linked"],
    // What a database outage mid-callback actually produces — verified by stopping Postgres against a
    // live instance. Bucketing this one would hide the clearest infrastructure signal there is.
    ["the code an infrastructure fault produces", "internal_server_error"],
  ])("records %s verbatim", (_label, code) => {
    recordSsoCallbackOutcome(
      "https://app.test/api/auth/callback/azuread",
      redirect(`https://app.test/auth/login?error=${code}`)
    );

    expect(contextOf()).toMatchObject({ ssoCallbackReason: code });
  });

  /**
   * The worst callback failure is the one that never produces a response at all: the request throws,
   * Next answers 500, nobody signs in. Recording only responses would have left precisely that case
   * invisible to the alert.
   */
  test("records a callback that threw", () => {
    recordSsoCallbackThrow("https://app.test/api/auth/callback/azuread");

    expect(contextOf()).toEqual({
      source: "sso-callback",
      ssoCallbackOutcome: "failure",
      ssoProvider: "azuread",
      ssoCallbackReason: "exception",
    });
    expect(contextLoggerMock.warn).toHaveBeenCalledWith("SSO callback failed");
  });

  test("stays silent when a non-callback endpoint throws", () => {
    recordSsoCallbackThrow("https://app.test/api/auth/sign-in/email");

    expect(logger.withContext).not.toHaveBeenCalled();
  });

  test.each([
    ["a non-callback auth endpoint", "https://app.test/api/auth/sign-in/email"],
    ["the callback list root", "https://app.test/api/auth/callback"],
    ["an unparseable URL", "not-a-url"],
  ])("stays silent for %s", (_label, url) => {
    recordSsoCallbackOutcome(url, redirect("/"));

    expect(logger.withContext).not.toHaveBeenCalled();
  });

  /**
   * A redirect the browser cannot follow is a failed sign-in. Both of these previously corrupted the
   * ratio rather than merely losing detail — a missing `Location` was recorded as a *success*, and a
   * malformed one threw into the outer catch so the callback vanished from both sides of the ratio.
   * The earlier test here asserted only that it did not throw, which is the weaker property and is
   * why the suite stayed green.
   */
  /**
   * `URLSearchParams.get` reads both `?error=` and a bare `?error` back as `""`, so a truthiness
   * check counted an ambiguous error parameter as a clean sign-in. Only a genuinely absent parameter
   * (`null`) is a success — same reasoning as the two cases below: anything the browser cannot
   * usefully follow belongs on the failure side, because success is the half the ratio must trust.
   */
  test.each([
    ["an empty error value", "https://app.test/auth/login?error="],
    ["a valueless error parameter", "https://app.test/auth/login?error"],
  ])("records %s as a failure, not a success", (_label, location) => {
    recordSsoCallbackOutcome("https://app.test/api/auth/callback/azuread", redirect(location));

    expect(contextOf()).toMatchObject({ ssoCallbackOutcome: "failure", ssoCallbackReason: "other" });
  });

  test("still records a redirect with no error parameter as a success", () => {
    recordSsoCallbackOutcome(
      "https://app.test/api/auth/callback/azuread",
      signedInRedirect("https://app.test/?welcome=1")
    );

    expect(contextOf()).toMatchObject({ ssoCallbackOutcome: "success" });
  });

  /**
   * #9026 review, P1. With `response_mode=form_post` Better Auth turns the POST callback into a 302 to
   * its own GET twin *before* validating state or exchanging the code, and `legacy-sso-callback.ts`
   * preserves that flow deliberately. Recording the hop adds a second outcome per sign-in, and since
   * the hop carries no `error` it lands on the success side — so a form_post flow failing 100% of the
   * time would still read as only 50% failures, under any threshold the alert picks.
   */
  test.each([
    ["the Better Auth twin", "https://app.test/api/auth/callback/azuread?code=abc&state=xyz"],
    ["a relative twin", "/api/auth/callback/azuread?code=abc&state=xyz"],
  ])("says nothing for the form_post hop to %s", (_label, location) => {
    recordSsoCallbackOutcome("https://app.test/api/auth/callback/azuread", redirect(location));

    expect(logger.withContext).not.toHaveBeenCalled();
  });

  test("the GET that follows the hop still records the real outcome", () => {
    recordSsoCallbackOutcome(
      "https://app.test/api/auth/callback/azuread",
      redirect("https://app.test/auth/login?error=state_mismatch")
    );

    expect(contextOf()).toMatchObject({
      ssoCallbackOutcome: "failure",
      ssoCallbackReason: "state_mismatch",
    });
  });

  /**
   * #9026 review, P2. The success destination is the caller's `callbackURL`, and `getSsoReturnToUrl`
   * keeps its query string — so `/page?error=retry` is a supported target. Reading `error` off the
   * redirect cannot tell that apart from Better Auth's own error redirect, which goes to the caller's
   * `errorCallbackURL` (`/auth/login` for every button here). The session cookie can.
   */
  test("a completed sign-in whose callbackURL carries its own error parameter is a success", () => {
    recordSsoCallbackOutcome(
      "https://app.test/api/auth/callback/azuread",
      signedInRedirect("https://app.test/some-page?error=retry")
    );

    expect(contextOf()).toMatchObject({ ssoCallbackOutcome: "success" });
    expect(contextLoggerMock.warn).not.toHaveBeenCalled();
  });

  test("a failure redirect to errorCallbackURL is still a failure", () => {
    recordSsoCallbackOutcome(
      "https://app.test/api/auth/callback/azuread",
      redirect("https://app.test/auth/login?error=account_not_linked")
    );

    expect(contextOf()).toMatchObject({
      ssoCallbackOutcome: "failure",
      ssoCallbackReason: "account_not_linked",
    });
  });

  /**
   * Verify-before-link recovery ends here on purpose: no session, no error, an inbox-verification
   * page. Counting it either way corrupts the ratio, so it is named and excluded from both sides.
   */
  test("recovery, with no session and no error, is neither a success nor a failure", () => {
    recordSsoCallbackOutcome(
      "https://app.test/api/auth/callback/openid",
      redirect("https://app.test/auth/verification-requested")
    );

    expect(contextOf()).toMatchObject({
      ssoCallbackOutcome: "incomplete",
      ssoCallbackReason: "no_session",
    });
    expect(contextLoggerMock.warn).not.toHaveBeenCalled();
    expect(contextLoggerMock.info).toHaveBeenCalledWith("SSO callback did not complete a sign-in");
  });

  test.each([
    ["a redirect with no Location", undefined, "missing_location"],
    ["a malformed Location", "http://[", "malformed_location"],
  ])("records %s as a failure", (_label, location, reason) => {
    expect(() =>
      recordSsoCallbackOutcome(
        "https://app.test/api/auth/callback/azuread",
        new Response(null, { status: 302, ...(location ? { headers: { location } } : {}) })
      )
    ).not.toThrow();

    expect(contextOf()).toMatchObject({ ssoCallbackOutcome: "failure", ssoCallbackReason: reason });
    expect(contextLoggerMock.warn).toHaveBeenCalledWith("SSO callback failed");
  });
});

/**
 * ENG-2882 contract: a provisioning rejection, end to end through the real library.
 *
 * The allow-list test above proves the recorder labels a reason once it arrives in the URL. What it
 * cannot prove is that the reason arrives at all, and that link is the one this whole defect is made
 * of: on 5.4.x the gate rejected by returning `false`, Better Auth's `createUser` resolved to `null`,
 * and `link-account.mjs` dereferenced it — so the browser landed on a generic `unable_to_create_user`
 * and the reason never left the server. The throw that replaced it only works because
 * `link-account.mjs` rethrows an `APIError` and `callback.mjs` turns one carrying a `code` into
 * `?error=<code>`. Both are Better Auth internals with no test of ours behind them.
 *
 * So this drives the real thing: a real `betterAuth` callback, a hook that throws exactly what the
 * gate throws, and the real recorder on the real `Response`. A Better Auth upgrade that stops
 * propagating the code — or starts swallowing it again — fails here rather than in production.
 * Endpoints are configured explicitly rather than by discovery: with no `jwks_uri` the userinfo
 * branch runs, so the stub needs no key material.
 *
 * The IdP is a `fetch` stub rather than a listening socket. `betterFetch` falls back to
 * `globalThis.fetch`, so stubbing it intercepts the token and userinfo calls while leaving every
 * Better Auth code path real — which is the part under test. Nothing here binds a port, and an
 * unexpected outbound URL throws rather than escaping to the network.
 */
describe("recordSsoCallbackOutcome — a real gate rejection through Better Auth (ENG-2882 contract)", () => {
  const BASE_URL = "http://localhost:3000";
  const IDP_ORIGIN = "https://stub-idp.test";
  let subjectCounter = 0;

  beforeAll(() => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL): Promise<Response> => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const json = (body: unknown): Response =>
        new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

      if (url.origin === IDP_ORIGIN && url.pathname === "/token") {
        return json({ access_token: "stub-access-token", token_type: "bearer" });
      }
      if (url.origin === IDP_ORIGIN && url.pathname === "/userinfo") {
        subjectCounter += 1;
        // `id` as well as `sub`: on the userinfo branch genericOAuth maps email/name but not sub->id,
        // and `accountSubject` then resolves the string "undefined" and fails the callback before it
        // ever reaches the hook. Fresh per call — reusing a subject signs into the first account.
        return json({
          sub: `stub-subject-${subjectCounter}`,
          id: `stub-subject-${subjectCounter}`,
          email: `rejected-${subjectCounter}@example.com`,
          email_verified: true,
          name: "Rejected User",
        });
      }
      // Loud rather than silent: a Better Auth upgrade that starts calling something else here would
      // otherwise reach the real network, or fail in a way that reads like a broken assertion.
      throw new Error(`Unexpected outbound request in the ENG-2882 contract test: ${url.href}`);
    });
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  /** The context the recorder logged with. Local: the helper of the same name is scoped elsewhere. */
  const loggedContext = () => vi.mocked(logger.withContext).mock.calls[0]?.[0];

  const buildAuth = (reason: string) =>
    betterAuth({
      baseURL: BASE_URL,
      secret: "eng2882-contract-secret-eng2882-contract",
      database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
      databaseHooks: {
        user: {
          create: {
            // Byte-for-byte what the gate's reject branch throws (better-auth-hooks.ts).
            before: async () => {
              throw new APIError("FORBIDDEN", {
                message: "SSO sign-up was rejected by the instance's provisioning policy.",
                code: reason,
              });
            },
          },
        },
      },
      plugins: [
        genericOAuth({
          config: [
            {
              providerId: "openid",
              clientId: "contract-test",
              clientSecret: "contract-test",
              authorizationUrl: `${IDP_ORIGIN}/authorize`,
              tokenUrl: `${IDP_ORIGIN}/token`,
              userInfoUrl: `${IDP_ORIGIN}/userinfo`,
              scopes: ["openid", "email", "profile"],
            },
          ],
        }),
      ],
    });

  /** Runs a full sign-in → callback, carrying the state cookie the callback validates against. */
  const rejectedCallback = async (reason: string): Promise<Response> => {
    const auth = buildAuth(reason);
    const signIn = await auth.handler(
      new Request(`${BASE_URL}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "openid", callbackURL: "/", errorCallbackURL: "/auth/login" }),
      })
    );
    const cookie = signIn.headers
      .getSetCookie()
      .map((entry) => entry.split(";")[0])
      .join("; ");
    const { url } = (await signIn.json()) as { url: string };
    const state = new URL(url).searchParams.get("state");

    return auth.handler(
      new Request(`${BASE_URL}/api/auth/callback/openid?code=stub-code&state=${state}`, {
        headers: { cookie },
      })
    );
  };

  test.each(SSO_PROVISIONING_REJECT_REASONS)(
    "carries %s out of the callback and records it",
    async (reason) => {
      const response = await rejectedCallback(reason);

      // The reason reached the browser rather than being flattened to `unable_to_create_user`.
      expect(response.headers.get("location")).toContain(`error=${reason}`);

      recordSsoCallbackOutcome(`${BASE_URL}/api/auth/callback/openid?code=stub-code`, response);

      expect(loggedContext()).toMatchObject({
        ssoCallbackOutcome: "failure",
        ssoProvider: "openid",
        ssoCallbackReason: reason,
      });
    }
  );
});
