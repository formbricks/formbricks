import { inspect } from "node:util";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { sendSsoSignInHint } from "@/modules/auth/forgot-password/lib/sso-sign-in-hint";
import { auth } from "@/modules/auth/lib/auth";
import { getUserByEmail } from "@/modules/auth/lib/user";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { queueAuditEventWithoutRequest } from "@/modules/ee/audit-logs/lib/handler";
import { getOfferedSsoProviders } from "@/modules/ee/sso/lib/linked-sso-providers";
import { processPasswordResetRequest } from "./password-reset-request";

const mocks = vi.hoisted(() => ({
  // Held in a box and exposed through a getter so a single test can flip it: `EMAIL_AUTH_ENABLED` is a
  // const import in the module, and the getter keeps the live binding readable per call.
  emailAuthEnabled: { value: true },
}));

vi.mock("server-only", () => ({}));

vi.mock("@/lib/constants", () => ({
  get EMAIL_AUTH_ENABLED() {
    return mocks.emailAuthEnabled.value;
  },
  WEBAPP_URL: "http://localhost:3000",
}));

vi.mock("@/modules/ee/sso/lib/linked-sso-providers", () => ({ getOfferedSsoProviders: vi.fn() }));
vi.mock("@/modules/auth/lib/user", () => ({ getUserByEmail: vi.fn() }));
vi.mock("@/modules/auth/lib/auth", () => ({ auth: { api: { requestPasswordReset: vi.fn() } } }));
vi.mock("@/modules/auth/forgot-password/lib/sso-sign-in-hint", () => ({ sendSsoSignInHint: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: vi.fn() }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEventWithoutRequest: vi.fn() }));
vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));

type TFoundUser = NonNullable<Awaited<ReturnType<typeof getUserByEmail>>>;
const foundUser = (identityProvider: TFoundUser["identityProvider"]): TFoundUser => ({
  id: "user123",
  email: "stored@example.com",
  locale: "en-US",
  emailVerified: true,
  isActive: true,
  identityProvider,
});

const requestHeaders = new Headers({ "user-agent": "vitest" });
const process = () =>
  processPasswordResetRequest({
    email: "Stored@Example.com",
    requestHeaders,
    requestMetadata: { ipAddress: "203.0.113.7", userAgent: "reset-test-agent" },
  });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.emailAuthEnabled.value = true;
});

describe("processPasswordResetRequest", () => {
  describe("who gets which mail", () => {
    test("requests a reset for an email-identity user, at the stored address", async () => {
      vi.mocked(getUserByEmail).mockResolvedValue(foundUser("email"));

      await process();

      expect(getUserByEmail).toHaveBeenCalledWith("Stored@Example.com");
      expect(auth.api.requestPasswordReset).toHaveBeenCalledExactlyOnceWith({
        body: { email: "stored@example.com", redirectTo: "http://localhost:3000/auth/forgot-password/reset" },
        headers: requestHeaders,
      });
      expect(sendSsoSignInHint).not.toHaveBeenCalled();
      // Short-circuits on `identityProvider === "email"`, so the extra queries never run for the common case.
      expect(getOfferedSsoProviders).not.toHaveBeenCalled();
    });

    test("sends nothing for an address with no account", async () => {
      vi.mocked(getUserByEmail).mockResolvedValue(null);

      await process();

      expect(auth.api.requestPasswordReset).not.toHaveBeenCalled();
      expect(sendSsoSignInHint).not.toHaveBeenCalled();
      // Nothing is charged to a budget either: there is no account to charge.
      expect(applyRateLimit).not.toHaveBeenCalled();
    });

    test("sends an SSO user whose provider is offered the sign-in hint naming it, not a reset", async () => {
      const ssoUser = foundUser("azuread");
      vi.mocked(getUserByEmail).mockResolvedValue(ssoUser);
      vi.mocked(getOfferedSsoProviders).mockResolvedValue(["azuread"]);

      await process();

      expect(getOfferedSsoProviders).toHaveBeenCalledWith(ssoUser);
      expect(sendSsoSignInHint).toHaveBeenCalledExactlyOnceWith(ssoUser, ["azuread"]);
      expect(auth.api.requestPasswordReset).not.toHaveBeenCalled();
    });

    /**
     * ENG-2590 case 2: while none of the user's providers is offered (lapsed licence, unconfigured
     * provider) the password signs them in, so the reset link comes back — for a user who never had a
     * password too: Better Auth creates the credential row on reset.
     */
    test("requests a reset for an SSO user when none of their providers is offered", async () => {
      vi.mocked(getUserByEmail).mockResolvedValue(foundUser("google"));
      vi.mocked(getOfferedSsoProviders).mockResolvedValue([]);

      await process();

      expect(auth.api.requestPasswordReset).toHaveBeenCalledOnce();
      expect(sendSsoSignInHint).not.toHaveBeenCalled();
    });

    test("on an SSO-only instance, sends the hint rather than a reset that could not sign them in", async () => {
      // Handing a password back where the operator disabled credential auth would be the "sign in around
      // the IdP" bypass that switching it off exists to prevent.
      mocks.emailAuthEnabled.value = false;
      const ssoUser = foundUser("google");
      vi.mocked(getUserByEmail).mockResolvedValue(ssoUser);
      vi.mocked(getOfferedSsoProviders).mockResolvedValue([]);

      await process();

      expect(auth.api.requestPasswordReset).not.toHaveBeenCalled();
      // Empty: the mail tells them SSO is unavailable here and to contact their administrator.
      expect(sendSsoSignInHint).toHaveBeenCalledExactlyOnceWith(ssoUser, []);
    });

    test("sends nothing when it cannot tell whether the user's SSO is offered", async () => {
      vi.mocked(getUserByEmail).mockResolvedValue(foundUser("google"));
      vi.mocked(getOfferedSsoProviders).mockRejectedValue(new Error("db down"));

      await process();

      expect(sendSsoSignInHint).not.toHaveBeenCalled();
      expect(auth.api.requestPasswordReset).not.toHaveBeenCalled();
      expect(applyRateLimit).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "user123" }),
        "SSO provider lookup failed during password reset"
      );
    });

    test.each(["email", "azuread"] as const)(
      "sends a deactivated %s user nothing, since neither mail leads anywhere",
      async (identityProvider) => {
        vi.mocked(getUserByEmail).mockResolvedValue({ ...foundUser(identityProvider), isActive: false });
        vi.mocked(getOfferedSsoProviders).mockResolvedValue(["azuread"]);

        await process();

        expect(auth.api.requestPasswordReset).not.toHaveBeenCalled();
        expect(sendSsoSignInHint).not.toHaveBeenCalled();
        expect(applyRateLimit).not.toHaveBeenCalled();
      }
    );
  });

  describe("per-account limit (ENG-3640)", () => {
    test("charges each mail to the account it is for", async () => {
      vi.mocked(getUserByEmail).mockResolvedValue(foundUser("email"));

      await process();

      expect(applyRateLimit).toHaveBeenCalledExactlyOnceWith(
        { interval: 3600, allowedPerInterval: 3, namespace: "auth:forgot:account", failClosed: true },
        "user123"
      );
      expect(applyRateLimit).toHaveBeenCalledBefore(vi.mocked(auth.api.requestPasswordReset));
    });

    test("sends no reset once the account's budget is spent", async () => {
      vi.mocked(getUserByEmail).mockResolvedValue(foundUser("email"));
      vi.mocked(applyRateLimit).mockRejectedValue(new TooManyRequestsError("limit"));

      await expect(process()).resolves.toBeUndefined();

      expect(auth.api.requestPasswordReset).not.toHaveBeenCalled();
      expect(queueAuditEventWithoutRequest).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        { userId: "user123" },
        "Forgot-password mail skipped: per-account limit reached"
      );
    });

    test("sends no hint once the account's budget is spent — one budget covers both mails", async () => {
      vi.mocked(getUserByEmail).mockResolvedValue(foundUser("azuread"));
      vi.mocked(getOfferedSsoProviders).mockResolvedValue(["azuread"]);
      vi.mocked(applyRateLimit).mockRejectedValue(new TooManyRequestsError("limit"));

      await process();

      expect(sendSsoSignInHint).not.toHaveBeenCalled();
    });

    test("logs, rather than mistaking for a spent budget, any other limiter failure", async () => {
      vi.mocked(getUserByEmail).mockResolvedValue(foundUser("email"));
      const error = new Error("unexpected");
      vi.mocked(applyRateLimit).mockRejectedValue(error);

      await expect(process()).resolves.toBeUndefined();

      expect(auth.api.requestPasswordReset).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ errName: error.name }),
        "Forgot-password request failed after the response"
      );
    });
  });

  describe("audit record", () => {
    test("records the reset against the account it was requested for, with the request's IP", async () => {
      vi.mocked(getUserByEmail).mockResolvedValue(foundUser("email"));

      await process();

      expect(queueAuditEventWithoutRequest).toHaveBeenCalledExactlyOnceWith({
        action: "passwordReset",
        targetType: "user",
        // Unauthenticated by design, so the actor is unknown — the honest record is that someone who
        // knows the address asked for a reset.
        userId: "unknown",
        userType: "user",
        targetId: "user123",
        organizationId: "unknown",
        status: "success",
        requestMetadata: { ipAddress: "203.0.113.7", userAgent: "reset-test-agent" },
      });
    });

    test("records nothing when the reset request fails, so the trail never claims one was made", async () => {
      vi.mocked(getUserByEmail).mockResolvedValue(foundUser("email"));
      vi.mocked(auth.api.requestPasswordReset).mockRejectedValue(new Error("db down"));

      await process();

      expect(queueAuditEventWithoutRequest).not.toHaveBeenCalled();
    });

    test("records no password reset for the SSO hint, which is not one", async () => {
      vi.mocked(getUserByEmail).mockResolvedValue(foundUser("azuread"));
      vi.mocked(getOfferedSsoProviders).mockResolvedValue(["azuread"]);

      await process();

      expect(queueAuditEventWithoutRequest).not.toHaveBeenCalled();
    });
  });

  describe("never throws, since nothing after the response would catch it", () => {
    test("swallows and logs a failed user lookup", async () => {
      const error = new Error("db down");
      vi.mocked(getUserByEmail).mockRejectedValue(error);

      await expect(process()).resolves.toBeUndefined();
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ errName: error.name }),
        "Forgot-password request failed after the response"
      );
      // A database error can quote the address it looked up, so the message never reaches the log.
      expect(inspect(vi.mocked(logger.error).mock.calls, { depth: null })).not.toContain("db down");
    });

    test("swallows and logs a failed reset request", async () => {
      vi.mocked(getUserByEmail).mockResolvedValue(foundUser("email"));
      vi.mocked(auth.api.requestPasswordReset).mockRejectedValue(new Error("smtp down"));

      await expect(process()).resolves.toBeUndefined();
      expect(logger.error).toHaveBeenCalledOnce();
    });
  });
});
