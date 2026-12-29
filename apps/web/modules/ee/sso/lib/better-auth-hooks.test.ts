import { callbackCtx, provisionDecision } from "./__mocks__/better-auth-hooks-setup";
import { describe, expect, test, vi } from "vitest";
import { SIGNUP_EMAIL_DOMAIN_BLOCKED_ERROR_CODE } from "@formbricks/types/errors";
import { enforceCredentialSignupBackstop } from "@/modules/auth/lib/credential-signup-backstop";
import { bindSetupProofToSsoSignIn } from "@/modules/auth/lib/setup-authorization";
import { getSsoProviderFromContext, ssoDatabaseHooks, ssoSetupProofBeforeHandler } from "./better-auth-hooks";
import { gateSsoProvisioning } from "./sso-provisioning";
import {
  getSsoProvisioningDecision,
  getSsoSignupRejectReason,
  runWithSsoRequestContext,
} from "./sso-request-context";

describe("ssoSetupProofBeforeHandler", () => {
  const getCookie = vi.fn(() => "setup-proof");

  test("ties an SSO sign-in to the setup proof of the browser starting it", async () => {
    await ssoSetupProofBeforeHandler({ path: "/sign-in/social", getCookie } as never);
    expect(bindSetupProofToSsoSignIn).toHaveBeenCalledWith("setup-proof");
  });

  test("leaves every other request alone", async () => {
    await ssoSetupProofBeforeHandler({ path: "/callback/:providerId", getCookie } as never);
    expect(bindSetupProofToSsoSignIn).not.toHaveBeenCalled();
  });
});

describe("getSsoProviderFromContext", () => {
  test("reads the provider from a generic-OAuth callback's params", () => {
    expect(
      getSsoProviderFromContext({ path: "/callback/:providerId", params: { providerId: "openid" } })
    ).toBe("openid");
  });

  test("reads the provider from a built-in social callback's params", () => {
    expect(getSsoProviderFromContext({ path: "/callback/:id", params: { id: "google" } })).toBe("google");
  });

  test("falls back to parsing a resolved callback path", () => {
    expect(getSsoProviderFromContext({ path: "/callback/azuread", params: {} })).toBe("azuread");
  });

  test.each([{ path: "/sign-up/email" }, { path: "/sign-in/email" }, {}, null, undefined])(
    "returns null for non-callback context %j",
    (ctx) => {
      expect(getSsoProviderFromContext(ctx as never)).toBeNull();
    }
  );
});

describe("ssoDatabaseHooks.user.create.before", () => {
  const before = ssoDatabaseHooks.user!.create!.before!;

  /**
   * ENG-2537. The documented way to reject here is `return false`, and it is what shipped — but Better
   * Auth then resolves `createUser` to `null` and answers with a generic `unable_to_create_user` redirect
   * (before 1.7.22 it also logged a TypeError for it). It must throw an APIError carrying a `code`
   * instead: that is the shape the OAuth callback catches and converts into a redirect naming our reason.
   */
  test("throws an APIError carrying the reason code when the provisioning gate rejects", async () => {
    vi.mocked(gateSsoProvisioning).mockResolvedValue({ action: "reject", reason: "missing_callback_url" });

    await expect(
      runWithSsoRequestContext(() => before({ id: "u1", email: "a@b.com" } as never, callbackCtx as never))
      // The `code` is load-bearing: `callback.mjs` only redirects for an APIError that carries one, and
      // rethrows otherwise — which is the 500 this replaces.
    ).rejects.toMatchObject({ status: "FORBIDDEN", body: { code: "missing_callback_url" } });
  });

  test("does not stash a provisioning decision for a rejected sign-up", async () => {
    vi.mocked(gateSsoProvisioning).mockResolvedValue({ action: "reject", reason: "missing_callback_url" });
    let stashed: ReturnType<typeof getSsoProvisioningDecision>;

    await runWithSsoRequestContext(async () => {
      await before({ id: "u1", email: "a@b.com" } as never, callbackCtx as never).catch(() => undefined);
      stashed = getSsoProvisioningDecision();
    });

    expect(stashed).toBeUndefined();
  });

  test("stashes the reject reason so the after-hook can redirect (personal email domain)", async () => {
    vi.mocked(gateSsoProvisioning).mockResolvedValue({
      action: "reject",
      reason: SIGNUP_EMAIL_DOMAIN_BLOCKED_ERROR_CODE,
    });
    let reason: string | undefined;
    await runWithSsoRequestContext(async () => {
      // The throw is the reject; the stashed reason is what the after-hook reads to rewrite the
      // redirect Better Auth produces from it.
      await before({ id: "u1", email: "spammer@gmail.com" } as never, callbackCtx as never).catch(
        () => undefined
      );
      reason = getSsoSignupRejectReason();
    });
    expect(reason).toBe(SIGNUP_EMAIL_DOMAIN_BLOCKED_ERROR_CODE);
  });

  test("fails loud when the request context is missing (route not wrapped in runWithSsoRequestContext)", async () => {
    // Without the wrapper a provision decision can't be stashed; fail rather than silently create a
    // user with no organization membership.
    await expect(before({ id: "u1", email: "a@b.com" } as never, callbackCtx as never)).rejects.toThrow(
      "SSO request context is missing"
    );
  });

  test("on provision: verifies email, denormalizes provider, sets locale + name fallback, and stashes the decision", async () => {
    let stashed: ReturnType<typeof getSsoProvisioningDecision>;
    const result = await runWithSsoRequestContext(async () => {
      // `emailVerified: true` is what the openid mapper resolves for an IdP that omits the claim — the
      // common path — so this stays a test about the other four enrichment fields.
      const r = await before(
        { id: "u1", email: "john.doe@example.com", emailVerified: true } as never,
        callbackCtx as never
      );
      stashed = getSsoProvisioningDecision();
      return r;
    });
    expect(result).toEqual({
      data: { emailVerified: true, identityProvider: "openid", locale: "en-US", name: "john doe" },
    });
    // image is present-as-undefined so Better Auth's transformInput drops it (no User.image column).
    expect(result).toHaveProperty("data.image", undefined);
    expect(stashed).toEqual(provisionDecision);
    expect(gateSsoProvisioning).toHaveBeenCalledWith({
      email: "john.doe@example.com",
      callbackUrl: "/",
      setupProof: "setup-proof",
    });
  });

  test("normalizes a clean provider-supplied name (unchanged, no fallback) when present", async () => {
    const result = await runWithSsoRequestContext(() =>
      before(
        { id: "u1", email: "a@b.com", name: "Ada Lovelace", emailVerified: true } as never,
        callbackCtx as never
      )
    );
    expect(result).toEqual({
      data: { emailVerified: true, identityProvider: "openid", locale: "en-US", name: "Ada Lovelace" },
    });
  });

  // ENG-1743: an IdP display name with common punctuation must never fail the sign-in. The provider
  // name is normalized to a ZUserName-valid form (allowlisted punctuation preserved, the rest collapsed
  // to a single space), so no `ValidationError: Invalid name format` is thrown from the SSO create path.
  test.each([
    { name: "J. Smith", expected: "J. Smith" }, // period preserved
    { name: "Smith & Co", expected: "Smith & Co" }, // ampersand preserved
    { name: "Ada  O'Neil", expected: "Ada O'Neil" }, // apostrophe kept, double space collapsed
    { name: "A/B Corp", expected: "A B Corp" }, // slash (not allowlisted) collapsed to space
    { name: "José 🎉 Núñez", expected: "José Núñez" }, // emoji stripped, accented letters kept
  ])("normalizes a punctuated provider name '$name' → '$expected'", async ({ name, expected }) => {
    const result = await runWithSsoRequestContext(() =>
      before({ id: "u1", email: "a@b.com", name } as never, callbackCtx as never)
    );
    expect(result).toMatchObject({ data: { name: expected } });
  });

  test("falls back to the email local-part when the provider name normalizes to empty", async () => {
    const result = await runWithSsoRequestContext(() =>
      before({ id: "u1", email: "jane.doe@example.com", name: "🎉🎉" } as never, callbackCtx as never)
    );
    expect(result).toMatchObject({ data: { name: "jane doe" } });
  });

  // ENG-1743 edge: if BOTH the provider name and the email local-part normalize to empty (a degenerate
  // service/machine account), fall back to a constant so the stored name is a valid non-empty
  // ZUserName — otherwise "" would pass Better Auth's create but throw on the user's first profile save.
  test("falls back to a constant when the provider name and email local-part both normalize to empty", async () => {
    const result = await runWithSsoRequestContext(() =>
      before({ id: "u1", email: "🎉@example.com", name: "🎉🎉" } as never, callbackCtx as never)
    );
    expect(result).toMatchObject({ data: { name: "User" } });
  });

  // ENG-2589: Better Auth computes the IdP's own `emailVerified` answer BEFORE this hook runs —
  // google reads `email_verified` from the id_token, github from /user/emails — and hands it to the
  // hook as `user.emailVerified`; whatever the hook returns is shallow-merged over it. Overwriting
  // with `true` mints a verified account for an address the IdP itself calls unproven (account
  // squatting: `reclaimUnverifiedLocalAuthIfNeeded` skips verified users, and an org invite to that
  // address lands on the squatter's account).
  describe("emailVerified follows the IdP's claim where it is a real signal (ENG-2589)", () => {
    const socialCtx = (id: string) => ({ ...callbackCtx, path: "/callback/:id", params: { id } });

    test.each(["google", "github"])("%s: an IdP-unverified email is not marked verified", async (id) => {
      const result = await runWithSsoRequestContext(() =>
        before({ id: "u1", email: "a@b.com", emailVerified: false } as never, socialCtx(id) as never)
      );
      expect(result).toMatchObject({ data: { emailVerified: false } });
    });

    test.each(["google", "github"])("%s: an IdP-verified email stays verified", async (id) => {
      const result = await runWithSsoRequestContext(() =>
        before({ id: "u1", email: "a@b.com", emailVerified: true } as never, socialCtx(id) as never)
      );
      expect(result).toMatchObject({ data: { emailVerified: true } });
    });

    // The generic providers are `raw-claim`: their mapProfileToUser has already resolved the raw
    // `email_verified` (absent → true, asserted false → false) and that value reaches the hook as
    // `user.emailVerified`, so the hook passes it through rather than deciding again. Asserting the
    // pass-through here is what stops a future edit re-introducing a blanket `true` that would
    // silently discard the mapper's answer — the claim-reading itself is covered in
    // better-auth-providers.oidc-saml.test.ts and end to end in better-auth-oidc-email-verified.test.ts.
    test.each(["openid", "azuread"])("%s: passes the mapper-resolved claim through", async (id) => {
      const genericCtx = { ...callbackCtx, params: { providerId: id } };
      const denied = await runWithSsoRequestContext(() =>
        before({ id: "u1", email: "a@b.com", emailVerified: false } as never, genericCtx as never)
      );
      expect(denied).toMatchObject({ data: { emailVerified: false } });

      const attested = await runWithSsoRequestContext(() =>
        before({ id: "u1", email: "a@b.com", emailVerified: true } as never, genericCtx as never)
      );
      expect(attested).toMatchObject({ data: { emailVerified: true } });
    });

    // SAML is `never-attests`: BoxyHQ carries no `email_verified` on any path, so there is no claim to
    // honour and the row is verified as it always has been — whatever value happens to arrive.
    test("saml: stays verified, because no claim can exist", async () => {
      const result = await runWithSsoRequestContext(() =>
        before(
          { id: "u1", email: "a@b.com", emailVerified: false } as never,
          { ...callbackCtx, params: { providerId: "saml" } } as never
        )
      );
      expect(result).toMatchObject({ data: { emailVerified: true } });
    });
  });

  /**
   * The credential branch now delegates to `enforceCredentialSignupBackstop`
   * (modules/auth/lib/credential-signup-backstop.ts), where its own suite covers the domain block and
   * the ENG-2293 closed-instance policy in detail. What matters HERE is the routing: a non-SSO context
   * must reach that policy rather than the SSO gate, and its answer must be passed through unaltered —
   * Better Auth reads the return value literally, so a hook that swallowed a `false` would silently
   * re-open every path the backstop closes.
   */
  test.each([
    { verdict: false as const, label: "a block" },
    { verdict: undefined, label: "an allow" },
  ])("routes a credential sign-up to the backstop and passes $label through", async ({ verdict }) => {
    vi.mocked(enforceCredentialSignupBackstop).mockResolvedValue(verdict);

    const result = await before({ id: "u1", email: "a@b.com" } as never, { path: "/sign-up/email" } as never);

    expect(result).toBe(verdict);
    expect(enforceCredentialSignupBackstop).toHaveBeenCalledWith("a@b.com");
    expect(gateSsoProvisioning).not.toHaveBeenCalled();
  });

  test("propagates a backstop rejection instead of creating the user", async () => {
    vi.mocked(enforceCredentialSignupBackstop).mockRejectedValue(new Error("signup disabled"));

    await expect(
      before({ id: "u1", email: "a@b.com" } as never, { path: "/sign-up/email" } as never)
    ).rejects.toThrow("signup disabled");
  });
});
