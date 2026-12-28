import { callbackCtx, constants, loggerError } from "./__mocks__/better-auth-hooks-setup";
import { APIError, getOAuthState } from "better-auth/api";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { SIGNUP_EMAIL_DOMAIN_BLOCKED_ERROR_CODE, TooManyRequestsError } from "@formbricks/types/errors";
import { getIsSamlSsoEnabled, getIsSsoEnabled } from "@/modules/ee/license-check/lib/utils";
import {
  getSsoProviderFromContext,
  spentInviteRedirectAfterHandler,
  ssoDatabaseHooks,
  ssoLicenseGateBefore,
  ssoRecoveryAfter,
  ssoSignupRejectRedirectAfter,
} from "./better-auth-hooks";
import { startSsoRecovery } from "./sso-recovery";
import {
  captureSsoIdentity,
  markSsoInviteSpent,
  runWithSsoRequestContext,
  setSsoSignupRejectReason,
} from "./sso-request-context";

describe("ssoDatabaseHooks.account.create.before", () => {
  const before = ssoDatabaseHooks.account!.create!.before!;

  // Better Auth 1.7.7 no longer writes the issuer; a 1.7.0 pod still looks accounts up by it.
  test.each([
    ["credential", "local:credential"],
    ["google", "https://accounts.google.com"],
    ["azuread", "local:oauth:azuread"],
    ["saml", "local:oauth:saml"],
  ])("stamps the 1.7.0 issuer on a new %s account", async (providerId, issuer) => {
    const account = { userId: "u1", providerId, accountId: "acc-1" };

    await expect(before(account as never, undefined as never)).resolves.toEqual({
      data: { ...account, issuer },
    });
  });
});

describe("ssoDatabaseHooks.account.create.after", () => {
  const after = ssoDatabaseHooks.account!.create!.after!;
  const ctxWith = (updateUser: unknown) => ({ context: { internalAdapter: { updateUser } } });

  test("denormalizes provider + accountId onto the user for SSO accounts", async () => {
    const updateUser = vi.fn().mockResolvedValue(undefined);
    await after(
      { userId: "u1", providerId: "azuread", accountId: "sub-123" } as never,
      ctxWith(updateUser) as never
    );
    expect(updateUser).toHaveBeenCalledWith("u1", {
      identityProvider: "azuread",
      identityProviderAccountId: "sub-123",
    });
  });

  test("skips credential (email/password) accounts", async () => {
    const updateUser = vi.fn();
    await after(
      { userId: "u1", providerId: "credential", accountId: "x" } as never,
      ctxWith(updateUser) as never
    );
    expect(updateUser).not.toHaveBeenCalled();
  });
});

describe("ssoLicenseGateBefore", () => {
  const samlCtx = { path: "/callback/:providerId", params: { providerId: "saml" } };

  test("ignores non-callback requests without checking the license", async () => {
    await ssoLicenseGateBefore({ path: "/sign-up/email" } as never);
    expect(getIsSsoEnabled).not.toHaveBeenCalled();
  });

  test("allows an SSO callback when SSO is licensed", async () => {
    await expect(ssoLicenseGateBefore(callbackCtx as never)).resolves.toBeUndefined();
    expect(getIsSsoEnabled).toHaveBeenCalled();
  });

  test("blocks an SSO callback when SSO is not licensed", async () => {
    vi.mocked(getIsSsoEnabled).mockResolvedValue(false);
    await expect(ssoLicenseGateBefore(callbackCtx as never)).rejects.toThrow("SSO is not enabled");
  });

  test("blocks a SAML callback when SAML is not licensed (even if SSO is)", async () => {
    vi.mocked(getIsSamlSsoEnabled).mockResolvedValue(false);
    await expect(ssoLicenseGateBefore(samlCtx as never)).rejects.toThrow("SAML SSO is not enabled");
  });

  test("allows a SAML callback when both SSO and SAML are licensed", async () => {
    await expect(ssoLicenseGateBefore(samlCtx as never)).resolves.toBeUndefined();
  });

  /**
   * Why SSO recovery needs no entitlement check of its own.
   *
   * Neither `POST /api/internal/verification-emails` nor `completeSsoRecovery` calls `getIsSsoEnabled`, which
   * reads like the "EE feature reachable without an entitlement check" that `.coderabbit.yaml` asks
   * reviewers to flag. What makes it safe is upstream: recovery has exactly one producer
   * (`startSsoRecovery`, called only from `ssoRecoveryAfterHandler`), that producer runs in
   * `hooks.after`, and this gate runs first in `hooks.before` selecting requests by the same
   * `resolveSsoIdentityProvider` predicate. On an unlicensed instance the callback is rejected before
   * the endpoint runs, so no intent is ever minted and there is nothing downstream to reach.
   *
   * Pinned per provider because that shared predicate IS the argument: narrow one side's selection and
   * the gate silently stops covering the other.
   */
  test.each(["google", "github", "azuread", "azure-ad", "openid", "saml"])(
    "rejects a %s callback when SSO is unlicensed, so no recovery intent can be minted",
    async (providerId) => {
      vi.mocked(getIsSsoEnabled).mockResolvedValue(false);

      await expect(
        ssoLicenseGateBefore({ path: "/callback/:providerId", params: { providerId } } as never)
      ).rejects.toThrow("SSO is not enabled");
    }
  );

  test("a request this gate ignores is one recovery ignores too", async () => {
    const nonCallback = { path: "/sign-up/email" } as never;

    await ssoLicenseGateBefore(nonCallback);

    expect(getIsSsoEnabled).not.toHaveBeenCalled();
    // The other half of the shared predicate: no provider resolved, so recovery declines to act.
    expect(getSsoProviderFromContext(nonCallback)).toBeNull();
  });
});

describe("ssoRecoveryAfter", () => {
  const collisionLocation = "https://app.test/error?error=account_not_linked";
  const makeCtx = (overrides: Record<string, unknown> = {}) => ({
    path: "/callback/:providerId",
    params: { providerId: "openid" },
    context: { responseHeaders: new Headers({ location: collisionLocation }) },
    redirect: vi.fn((url: string) => new Error(`redirect:${url}`)),
    ...overrides,
  });

  test("starts recovery and redirects on a collision with a captured identity + existing user", async () => {
    const redirect = vi.fn((url: string) => new Error(`redirect:${url}`));
    const ctx = makeCtx({ redirect });
    await runWithSsoRequestContext(async () => {
      captureSsoIdentity({ email: "a@b.com", providerAccountId: "sub-1" });
      await expect(ssoRecoveryAfter(ctx as never)).rejects.toBeDefined(); // throws ctx.redirect(...)
    });
    expect(startSsoRecovery).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "openid",
        account: expect.objectContaining({ providerAccountId: "sub-1" }),
      })
    );
    expect(redirect).toHaveBeenCalledWith(expect.stringContaining("/auth/verification-requested"));
  });

  test("ignores callbacks that did not collide", async () => {
    const ctx = makeCtx({ context: { responseHeaders: new Headers({ location: "https://app.test/ok" }) } });
    await runWithSsoRequestContext(async () => {
      captureSsoIdentity({ email: "a@b.com", providerAccountId: "sub-1" });
      await ssoRecoveryAfter(ctx as never);
    });
    expect(startSsoRecovery).not.toHaveBeenCalled();
  });

  test("ignores collisions with no captured identity", async () => {
    const ctx = makeCtx();
    await runWithSsoRequestContext(() => ssoRecoveryAfter(ctx as never));
    expect(startSsoRecovery).not.toHaveBeenCalled();
  });

  test("ignores collisions with no matching existing user", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    const ctx = makeCtx();
    await runWithSsoRequestContext(async () => {
      captureSsoIdentity({ email: "ghost@b.com", providerAccountId: "sub-1" });
      await ssoRecoveryAfter(ctx as never);
    });
    expect(startSsoRecovery).not.toHaveBeenCalled();
  });

  test("ignores non-SSO callbacks", async () => {
    const ctx = makeCtx({ path: "/sign-up/email", params: {} });
    await ssoRecoveryAfter(ctx as never);
    expect(startSsoRecovery).not.toHaveBeenCalled();
  });

  test("ignores callbacks with no response-redirect headers", async () => {
    const ctx = makeCtx({ context: {} });
    await runWithSsoRequestContext(async () => {
      captureSsoIdentity({ email: "a@b.com", providerAccountId: "sub-1" });
      await ssoRecoveryAfter(ctx as never);
    });
    expect(startSsoRecovery).not.toHaveBeenCalled();
  });

  test("still recovers (empty callbackUrl) when the OAuth state is unavailable", async () => {
    vi.mocked(getOAuthState).mockRejectedValue(new Error("no state"));
    const redirect = vi.fn((url: string) => new Error(`redirect:${url}`));
    const ctx = makeCtx({ redirect });
    await runWithSsoRequestContext(async () => {
      captureSsoIdentity({ email: "a@b.com", providerAccountId: "sub-1" });
      await expect(ssoRecoveryAfter(ctx as never)).rejects.toBeDefined();
    });
    expect(startSsoRecovery).toHaveBeenCalledWith(expect.objectContaining({ callbackUrl: "" }));
    expect(redirect).toHaveBeenCalled();
  });

  /**
   * ENG-2558: this handler runs in Better Auth's `hooks.after`, where anything that is not an APIError
   * (a `ctx.redirect` is one) escapes to better-call's router and becomes a 500 with an empty body. The
   * recovery start fails for ordinary operational reasons — SMTP down, the per-recipient cap on the
   * recovery email reached by a user retrying sign-in, a missing secret — so each must land on the
   * existing recovery-failure redirect instead.
   */
  describe("when starting recovery fails", () => {
    const failureRedirect = "http://localhost:3000/auth/login?error=OAuthAccountNotLinked&callbackUrl=";

    test("redirects to the recovery-failure page when the recovery email cap is reached", async () => {
      const error = new TooManyRequestsError("Maximum number of requests reached");
      vi.mocked(startSsoRecovery).mockRejectedValue(error);
      const redirect = vi.fn((url: string) => new APIError("FOUND", { message: `redirect:${url}` }));
      const ctx = makeCtx({ redirect });

      await runWithSsoRequestContext(async () => {
        captureSsoIdentity({ email: "a@b.com", providerAccountId: "sub-1" });
        await expect(ssoRecoveryAfter(ctx as never)).rejects.toBeInstanceOf(APIError);
      });

      expect(redirect).toHaveBeenCalledTimes(1);
      expect(redirect).toHaveBeenCalledWith(
        `${failureRedirect}${encodeURIComponent("http://localhost:3000/")}`
      );
      expect(loggerError).toHaveBeenCalledWith(
        expect.objectContaining({ errName: error.name, provider: "openid", userId: "u1" }),
        expect.any(String)
      );
      // Name and frames only (`loggableError`): the message stays out of the log.
      expect(JSON.stringify(loggerError.mock.calls)).not.toContain(error.message);
    });

    test("redirects to the recovery-failure page when the existing-user lookup fails", async () => {
      const error = new Error("connection terminated");
      vi.mocked(prisma.user.findUnique).mockRejectedValue(error);
      const redirect = vi.fn((url: string) => new APIError("FOUND", { message: `redirect:${url}` }));
      const ctx = makeCtx({ redirect });

      await runWithSsoRequestContext(async () => {
        captureSsoIdentity({ email: "a@b.com", providerAccountId: "sub-1" });
        await expect(ssoRecoveryAfter(ctx as never)).rejects.toBeInstanceOf(APIError);
      });

      expect(startSsoRecovery).not.toHaveBeenCalled();
      expect(redirect).toHaveBeenCalledWith("http://localhost:3000/auth/login?error=OAuthAccountNotLinked");
      expect(loggerError).toHaveBeenCalledWith(
        expect.objectContaining({ errName: "Error", provider: "openid" }),
        expect.any(String)
      );
    });
  });
});

describe("ssoSignupRejectRedirectAfter", () => {
  // Under a custom subpath, which a redirect built with `new URL("/…", WEBAPP_URL)` would drop.
  beforeEach(() => {
    constants.WEBAPP_URL = "http://localhost:3000/custom-path";
  });
  afterEach(() => {
    constants.WEBAPP_URL = "http://localhost:3000";
  });

  const makeCtx = (overrides: Record<string, unknown> = {}) => ({
    path: "/callback/:providerId",
    params: { providerId: "openid" },
    context: {
      responseHeaders: new Headers({ location: "https://app.test/auth/login?error=unable_to_create_user" }),
    },
    redirect: vi.fn((url: string) => new Error(`redirect:${url}`)),
    ...overrides,
  });

  test("rewrites the redirect to /auth/signup when a personal-email rejection was stashed", async () => {
    const redirect = vi.fn((url: string) => new Error(`redirect:${url}`));
    const ctx = makeCtx({ redirect });
    await runWithSsoRequestContext(async () => {
      setSsoSignupRejectReason(SIGNUP_EMAIL_DOMAIN_BLOCKED_ERROR_CODE);
      await expect(ssoSignupRejectRedirectAfter(ctx as never)).rejects.toBeDefined(); // throws ctx.redirect
    });
    expect(redirect).toHaveBeenCalledWith(
      `http://localhost:3000/custom-path/auth/signup?error=${SIGNUP_EMAIL_DOMAIN_BLOCKED_ERROR_CODE}`
    );
  });

  // ENG-7531: an SSO claim of an instance without an administrator goes back to the page that asks for the token.
  test("rewrites the redirect to /setup/signup when the setup token is missing", async () => {
    const redirect = vi.fn((url: string) => new Error(`redirect:${url}`));
    const ctx = makeCtx({ redirect });
    await runWithSsoRequestContext(async () => {
      setSsoSignupRejectReason("setup_token_required");
      await expect(ssoSignupRejectRedirectAfter(ctx as never)).rejects.toBeDefined();
    });
    expect(redirect).toHaveBeenCalledWith(
      "http://localhost:3000/custom-path/setup/signup?error=setup_token_required"
    );
  });

  test("does nothing when no rejection was stashed", async () => {
    const redirect = vi.fn();
    const ctx = makeCtx({ redirect });
    await runWithSsoRequestContext(() => ssoSignupRejectRedirectAfter(ctx as never));
    expect(redirect).not.toHaveBeenCalled();
  });

  test("does nothing for a reason no other page can help with", async () => {
    const redirect = vi.fn();
    const ctx = makeCtx({ redirect });
    await runWithSsoRequestContext(async () => {
      setSsoSignupRejectReason("missing_callback_url");
      await ssoSignupRejectRedirectAfter(ctx as never);
    });
    expect(redirect).not.toHaveBeenCalled();
  });

  test("does nothing when Better Auth set no redirect location", async () => {
    const redirect = vi.fn();
    const ctx = makeCtx({ redirect, context: {} });
    await runWithSsoRequestContext(async () => {
      setSsoSignupRejectReason(SIGNUP_EMAIL_DOMAIN_BLOCKED_ERROR_CODE);
      await ssoSignupRejectRedirectAfter(ctx as never);
    });
    expect(redirect).not.toHaveBeenCalled();
  });
});

// ENG-8359: the callback URL is the invite's page, and the sign-up already spent the invite.
describe("spentInviteRedirectAfterHandler", () => {
  /** Runs the handler after a sign-up; throws `redirect:<url>` when it rewrites the redirect. */
  const redirectAfterSignUp = (location: string | null, inviteSpent: boolean) => {
    const ctx = {
      context: { responseHeaders: new Headers(location ? { location } : {}) },
      redirect: (url: string) => new Error(`redirect:${url}`),
    };
    runWithSsoRequestContext(() => {
      if (inviteSpent) markSsoInviteSpent();
      spentInviteRedirectAfterHandler(ctx as never);
    });
  };

  afterEach(() => {
    constants.WEBAPP_URL = "http://localhost:3000";
  });

  // The sign-up form appends `/invite` to WEBAPP_URL as it is configured.
  test.each([
    ["http://localhost:3000", "http://localhost:3000/"],
    ["https://app.example.com/", "https://app.example.com/"],
    ["https://example.com/feedback", "https://example.com/feedback"],
  ])("sends a member whose sign-up spent the invite to the app at %s", (webAppUrl, target) => {
    constants.WEBAPP_URL = webAppUrl;
    expect(() => {
      redirectAfterSignUp(`${webAppUrl}/invite?token=tok`, true);
    }).toThrow(new Error(`redirect:${target}`));
  });

  test.each([
    ["the invite was not spent", "http://localhost:3000/invite?token=tok", false],
    ["the redirect is not the invite page", "http://localhost:3000/auth/login?error=x", true],
    ["there is no redirect", null, true],
  ] as const)("keeps the redirect when %s", (_label, location, inviteSpent) => {
    expect(() => {
      redirectAfterSignUp(location, inviteSpent);
    }).not.toThrow();
  });
});
