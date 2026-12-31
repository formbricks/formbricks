import "server-only";
import type { BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware, getOAuthState } from "better-auth/api";
import { prisma } from "@formbricks/database";
import { BootstrapAdminMarker } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { SIGNUP_EMAIL_DOMAIN_BLOCKED_ERROR_CODE } from "@formbricks/types/errors";
import { normalizeUserName } from "@formbricks/types/user";
import { WEBAPP_URL } from "@/lib/constants";
import { markInstanceSetupCompleted } from "@/lib/instance/service";
import { identifyPostHogPerson } from "@/lib/posthog";
import { getRequestCookies } from "@/lib/request-scope";
import { findMatchingLocale } from "@/lib/utils/locale";
import { loggableError } from "@/lib/utils/loggable-error";
import { trimTrailingSlashes } from "@/lib/utils/strings";
import { getAttributionPropertiesFromCookies } from "@/modules/auth/lib/attribution";
import { enforceCredentialSignupBackstop } from "@/modules/auth/lib/credential-signup-backstop";
import {
  SETUP_PROOF_COOKIE_NAME,
  bindSetupProofToSsoSignIn,
  getBoundSetupProof,
} from "@/modules/auth/lib/setup-authorization";
import type { TSsoProvisioningRejectReason } from "@/modules/auth/lib/sso-provisioning-reject-reasons";
import { getIsSamlSsoEnabled, getIsSsoEnabled } from "@/modules/ee/license-check/lib/utils";
import { LINKED_SSO_LOOKUP_SELECT } from "./account-linking";
import { canonicalAccountIssuer } from "./constants";
import { resolveSsoEmailVerifiedForCreate } from "./email-verification-policy";
import { type TSsoIdentityProvider, normalizeSsoProvider } from "./provider-normalization";
import { getSsoRecoveryFailureRedirectUrl } from "./recovery-outcomes";
import { gateSsoProvisioning, provisionSsoUserMemberships } from "./sso-provisioning";
import { startSsoRecovery } from "./sso-recovery";
import {
  getPendingSsoIdentity,
  getSsoAttributionProperties,
  getSsoProvisioningDecision,
  getSsoSignupRejectReason,
  isSsoInviteSpent,
  markSsoInviteSpent,
  setSsoAttributionProperties,
  setSsoProvisioningDecision,
  setSsoSignupRejectReason,
} from "./sso-request-context";
import { recordSsoUserCreated, recordUnverifiedSsoSignup } from "./sso-signup-audit";

/**
 * Resolve the SSO provider id from a Better Auth callback endpoint context, else null.
 *
 * Better Auth sets `context.path` to the ROUTE PATTERN — `/callback/:id` for both built-in social
 * providers and, since Better Auth 1.7 (ENG-2343), the `genericOAuth` plugin too (it now shares the
 * social-provider route instead of its own `/oauth2/callback/:providerId`) — and the matched provider
 * on `context.params` (`providerId` or `id`). We prefer the parsed param and fall back to parsing a
 * resolved path. Returns null for non-callback paths (e.g. `/sign-up/email`) so the hooks below
 * only act on SSO sign-ups.
 */
export const getSsoProviderFromContext = (
  context: { path?: string; params?: Record<string, string | undefined> } | null | undefined
): string | null => {
  const path = context?.path;
  if (!path?.includes("/callback")) return null;
  const fromParams = context?.params?.providerId ?? context?.params?.id;
  if (fromParams && !fromParams.startsWith(":")) return fromParams;
  const match = /\/callback\/([^/?:]+)$/.exec(path);
  return match ? match[1] : null;
};

/**
 * The SSO provider this Better Auth endpoint context belongs to, normalized to the Prisma enum, or
 * null when the context is not an SSO callback at all (e.g. `/sign-up/email`). Every hook below opens
 * with this pair of calls, so it lives here once.
 */
const resolveSsoIdentityProvider = (
  context: Parameters<typeof getSsoProviderFromContext>[0]
): TSsoIdentityProvider | null => {
  const provider = getSsoProviderFromContext(context);
  return provider ? normalizeSsoProvider(provider) : null;
};

/**
 * Fallback display name when the IdP supplies no name: humanize the email local-part (treat `. _ +` as
 * word separators) and run it through the shared normalizer. The name allowlist lives only in
 * normalizeUserName (tied to ZUserName), so there is no second name regex here that could drift.
 */
const deriveNameFromEmail = (email: string): string =>
  normalizeUserName(email.split("@")[0].replace(/[._+]+/g, " "));

/**
 * Narrow Better Auth's per-sign-in profile override down to the display name.
 *
 * The SSO providers set `overrideUserInfo`, which makes
 * `handleOAuthUserInfo` re-write the user row on every sign-in so a directory rename reaches
 * Formbricks. It writes the whole profile in one call — `{ name, image, email, emailVerified }` —
 * and two of those are wrong here:
 *
 *  - **`image`** would break sign-in outright. `User` has no `image` column (parity with
 *    `provisionNewSsoUser`, which never stored one), so the Prisma update throws. `user.create.before`
 *    already strips it on the sign-up path; this is the same strip on the sign-in path.
 *  - **`email`** is the account identity. Rewriting it from a provider claim would bypass the
 *    email-change verification flow, and a claim that collides with another row's unique email would
 *    fail the update mid-sign-in. A changed work address stays a deliberate, verified action.
 *
 * What is left — the name — is normalized exactly as on sign-up, so ENG-1743 can't come back through
 * the update path: an IdP name is untrusted input either way, and a raw one would persist here and
 * break the user's next profile save.
 *
 * Runs for SSO callbacks only, and only for the override write. Every other user update reaches the
 * adapter untouched: a `POST /change-email`, the `emailVerified` flip on the link path, and the
 * `identityProvider` denormalization in `account.create.after` (which is itself an `updateUser` on
 * the callback request, and is distinguished by carrying neither `name` nor `image`).
 */
export const ssoProfileSyncUpdateBefore = async (
  user: Record<string, unknown>,
  context?: { path?: string; params?: Record<string, string | undefined> } | null
  // oxlint-disable-next-line typescript/require-await -- Better Auth types a database hook as returning a promise
): Promise<{ data: Record<string, unknown> } | void> => {
  if (!resolveSsoIdentityProvider(context)) return; // not an SSO callback

  // `handleOAuthUserInfo` destructures `name` and `image` out of the resolved userInfo, so both keys
  // are present on the override write and absent from every other update made on this request.
  //
  // That is also what keeps ENG-2589's verified-upgrade intact: Better Auth flips an unverified row
  // through a DEDICATED `updateUser(id, { emailVerified: true })` (`oauth2/link-account.mjs`), which
  // carries neither key and so returns here untouched. It also runs before the override write below,
  // so by the time we drop `emailVerified` the upgrade has already landed.
  if (!("name" in user) && !("image" in user)) return;

  // An `undefined` value drops the field from the update: on `action: "update"` the adapter's
  // transformInput skips every undefined field that has no `onUpdate`, which is all four of these.
  const normalizedName = typeof user.name === "string" ? normalizeUserName(user.name) : "";
  return {
    data: {
      image: undefined,
      email: undefined,
      emailVerified: undefined,
      // Unlike sign-up there is already a good name in the row, so a name that normalizes away
      // (emoji-only, punctuation-only) leaves it alone rather than falling back to the email
      // local-part — that would be a downgrade, and it would repeat on every sign-in.
      name: normalizedName || undefined,
    },
  };
};

/**
 * Better Auth `databaseHooks` re-expressing Formbricks' SSO sign-up flow (design doc §13), reusing
 * the existing logic via `./sso-provisioning`:
 *  - `user.create.before` — gate the SSO sign-up (`gateSsoProvisioning`; a reject THROWS an APIError
 *    carrying the reason code, which aborts Better Auth's user+account transaction, so no orphan user
 *    is created — see the reject below for why `return false` is wrong here);
 *    stash the resolved decision for the after-hook; and enrich the insert (email-verified — the IdP's
 *    own claim, trusted per `./email-verification-policy`; `identityProvider`; request-matched
 *    `locale`; email-localpart name fallback).
 *  - `user.create.after` — run the membership/team/notification provisioning (`provisionSsoUserMemberships`).
 *  - `user.update.before` — narrow the per-sign-in profile override to the display name
 *    (`ssoProfileSyncUpdateBefore`), which is the write `overrideUserInfo` performs on every sign-in.
 *  - `account.create.after` — denormalize `identityProvider` + `identityProviderAccountId` onto
 *    `User` for legacy SSO lookups (`findLegacyExactMatch`), parity with `syncSsoIdentityForUser`.
 *
 * These hooks are LIVE: the `[...all]` route is mounted (its handler wraps `auth.handler` in
 * `runWithSsoRequestContext` for the before→after carry) and `emailVerified` is a boolean column. The
 * per-callback license re-check is `ssoLicenseGateBefore`, below; the verify-before-link recovery flow
 * is wired via `ssoRecoveryAfter` + the `/sso-recovery/sign-in` plugin.
 */
export const ssoDatabaseHooks: NonNullable<BetterAuthOptions["databaseHooks"]> = {
  user: {
    create: {
      before: async (user, context) => {
        const identityProvider = resolveSsoIdentityProvider(context);
        // Not an SSO callback → a credential user creation, whose policy is a separate concern.
        if (!identityProvider) return enforceCredentialSignupBackstop(user.email);

        // Provisioning gate — orphan-safe: a reject aborts Better Auth's user+account transaction, so
        // no half-created user survives (a post-commit after-hook could not reject safely).
        let callbackUrl = "";
        try {
          callbackUrl = (await getOAuthState())?.callbackURL ?? "";
        } catch {
          // Non-OAuth context / state unavailable → treat as no callback URL.
        }
        const decision = await gateSsoProvisioning({
          email: user.email,
          callbackUrl,
          // ENG-7531: what lets this browser claim an instance that has no administrator yet.
          setupProof: await getBoundSetupProof(context?.getCookie(SETUP_PROOF_COOKIE_NAME) ?? null),
        });
        if (decision.action === "reject") {
          // Stash the reason (request scope) so the after-hook can turn Better Auth's generic
          // create-failure redirect into a tailored one (`REJECT_REDIRECT_PATHS`).
          setSsoSignupRejectReason(decision.reason);
          // THROW, do not `return false` (ENG-2537). Returning false is the documented way to reject,
          // but Better Auth then has `createUser` resolve to `null` (`db/with-hooks.mjs`), and
          // `oauth2/link-account.mjs` answers that with a generic `unable_to_create_user` redirect, so
          // the user never sees why. (Before Better Auth 1.7.22 it also dereferenced the null and logged
          // a TypeError our logger forwarded to Sentry, FORMBRICKS-19M.)
          //
          // An APIError carrying a `code` is the shape the OAuth callback handles deliberately: it
          // catches one and turns it into a redirect naming that code (`api/routes/callback.mjs`),
          // which is what lets the after-hook below rewrite the destination.
          //
          // Nothing is orphaned either way — `with-hooks.mjs` returns null BEFORE the insert, so the
          // rolled-back transaction was always empty — but the throw makes that explicit rather than
          // incidental.
          throw new APIError("FORBIDDEN", {
            message: "SSO sign-up was rejected by the instance's provisioning policy.",
            code: decision.reason,
          });
        }
        setSsoProvisioningDecision(decision); // carried to user.create.after (the membership writes)

        // Read the marketing attribution cookie here, in request scope, and carry it to the
        // after-hook (which runs post-commit, where re-reading the cookie is unreliable). The
        // `user_signed_in` path clears the cookie via finalizeSuccessfulSignIn on the same request.
        try {
          setSsoAttributionProperties(getAttributionPropertiesFromCookies(await getRequestCookies()));
        } catch {
          // Best-effort: attribution is non-critical and must never block sign-up.
        }

        // Enrich the row in a single INSERT (shallow-merged): IdP-attested email, denormalized
        // provider, request-matched locale, and an email-localpart name when the IdP gave none.
        return {
          data: {
            // The IdP's own answer reaches us as `user.emailVerified` — computed by Better Auth for
            // google/github, by our own `mapProfileToUser` for the generic providers — and whatever we
            // return here is shallow-merged over it. How far each provider's claim is trusted lives in
            // one table, `./email-verification-policy` (ENG-2589).
            emailVerified: resolveSsoEmailVerifiedForCreate(identityProvider, user.emailVerified),
            identityProvider,
            locale: await findMatchingLocale(),
            // `User` has no `image` column (parity with provisionNewSsoUser, which never stored it).
            // Strip Better Auth's default image mapping (Google picture / GitHub avatar / OIDC
            // picture): transformInput drops undefined fields that have no schema default, so this
            // prevents a prisma.user.create validation error on SSO sign-up.
            image: undefined,
            // Normalize the IdP-supplied display name to a form ZUserName accepts (ENG-1743): external
            // provider names are untrusted and may carry punctuation ("J. Smith", "Smith & Co") that
            // would otherwise persist raw and later break a profile save. Fall back to the email
            // local-part, then to a constant, so the stored name is always a valid, non-empty
            // ZUserName — even for degenerate input (emoji-only name + symbol-only email local-part),
            // which would otherwise re-trigger the ENG-1743 error on the user's first profile save.
            name: (user.name && normalizeUserName(user.name)) || deriveNameFromEmail(user.email) || "User",
            // ENG-2247: the fresh-instance bootstrap marker, when the gate above admitted this sign-up
            // on that ground alone. `undefined` on every other path — transformInput drops an undefined
            // field with no schema default, so the row is inserted with NULL exactly as it was before.
            isBootstrapAdmin: decision.isBootstrapAdmin ? BootstrapAdminMarker.bootstrapAdmin : undefined,
          },
        };
      },
      after: async (user, context) => {
        const decision = getSsoProvisioningDecision();
        if (!decision) return; // not a gated SSO sign-up
        const identityProvider = resolveSsoIdentityProvider(context);
        if (!identityProvider) return;

        // ENG-7313: the instance is set up from the moment its first user exists, on every provision
        // path — not only the bootstrap-administrator one. Not fatal: the user is already committed, and
        // getIsFreshInstance writes the marker too once it sees a user.
        if (decision.wasFreshInstance) {
          await markInstanceSetupCompleted().catch((error: unknown) =>
            logger.error(
              { ...loggableError(error), userId: user.id },
              "Failed to record that the instance is set up"
            )
          );
        }

        let provisioningFailed = false;
        try {
          const { inviteSpent } = await provisionSsoUserMemberships({
            userId: user.id,
            email: user.email,
            name: user.name,
            provider: identityProvider,
            organizationId: decision.organizationId,
            assignToDefaultTeam: decision.assignToDefaultTeam,
            signupSource: decision.signupSource,
            useDefaultOrganization: decision.useDefaultOrganization,
            inviteId: decision.inviteId,
            attributionProperties: getSsoAttributionProperties(),
          });
          if (inviteSpent) markSsoInviteSpent();
        } catch (error) {
          provisioningFailed = true;
          throw error;
        } finally {
          // The account is committed either way, so it is recorded either way, and a failed provisioning
          // cannot swallow the unverified-address signal. `created` first, so the audit log never shows
          // the marker update on a user it has not yet seen created.
          recordSsoUserCreated({
            user,
            organizationId: decision.organizationId,
            provisioningFailed,
          });
          if (!user.emailVerified) {
            recordUnverifiedSsoSignup({
              userId: user.id,
              organizationId: decision.organizationId,
              provider: identityProvider,
            });
          }
        }

        // Mark the new SSO user as identified in PostHog (parity with the credentials sign-up
        // path). provisionSsoUserMemberships only emits a bare `user_signed_up` capture, which
        // keeps the person unidentified; this fires `$identify` so `is_identified` flips.
        identifyPostHogPerson(user.id, { email: user.email, name: user.name });
      },
    },
    update: {
      before: ssoProfileSyncUpdateBefore,
    },
  },
  account: {
    create: {
      // Better Auth 1.7.7 no longer writes `Account.issuer`, but a 1.7.0 pod (a rolling deploy or a
      // rollback) still finds accounts by it and cannot see a row without one. Stamp the value 1.7.0
      // would have written, credential rows included. Remove with `credential-issuer-heal.ts` once a
      // rollback to 1.7.0 is off the table.
      before: (account) =>
        Promise.resolve({ data: { ...account, issuer: canonicalAccountIssuer(account.providerId) } }),
      after: async (account, context) => {
        if (!context || account.providerId === "credential") return; // email/password, not SSO
        const identityProvider = normalizeSsoProvider(account.providerId);
        if (!identityProvider) return;
        // The provider account id isn't available in user.create.before (the account row is created
        // separately), so denormalize both columns here, once the account exists.
        await context.context.internalAdapter.updateUser(account.userId, {
          identityProvider,
          identityProviderAccountId: account.accountId,
        });
      },
    },
  },
};

/**
 * Request hook (`hooks.before`) that re-checks the SSO license on every SSO callback — parity with
 * the legacy NextAuth SSO callback's runtime license checks. Provider registration is gated by
 * `ENTERPRISE_LICENSE_KEY` (broad); this verifies the specific `sso`/`saml` feature flags on every
 * callback. It runs for ALL SSO sign-ins (including existing users, who skip `user.create` and so
 * aren't seen by the databaseHooks gate) and catches a license that changes at runtime. Blocks with
 * 403 when disabled.
 *
 * NOTE (cutover): on a browser callback this surfaces as a 403; redirecting to the auth error page
 * (matching NextAuth's behavior) is a Phase 7 refinement.
 */
export const ssoLicenseGateBeforeHandler = async (ctx: AuthHookContext): Promise<void> => {
  const identityProvider = resolveSsoIdentityProvider(ctx);
  if (!identityProvider) return; // not an SSO callback → no license gate

  if (!(await getIsSsoEnabled())) {
    throw new APIError("FORBIDDEN", { message: "SSO is not enabled for this instance." });
  }
  if (identityProvider === "saml" && !(await getIsSamlSsoEnabled())) {
    throw new APIError("FORBIDDEN", { message: "SAML SSO is not enabled for this instance." });
  }
};

export const ssoLicenseGateBefore = createAuthMiddleware(ssoLicenseGateBeforeHandler);

/** Request hook (`hooks.before`): an SSO sign-in started from the setup page carries its setup proof along. */
export const ssoSetupProofBeforeHandler = async (ctx: AuthHookContext): Promise<void> => {
  if (ctx.path !== "/sign-in/social") return;
  await bindSetupProofToSsoSignIn(ctx.getCookie(SETUP_PROOF_COOKIE_NAME));
};

/**
 * Request hook (`hooks.after`) that turns Better Auth's "account not linked" collision into
 * Formbricks' verify-before-link SSO recovery (design doc §13). With `accountLinking.enabled:false`,
 * an SSO sign-in whose email matches an existing account redirects to `?error=account_not_linked`.
 * We detect that on the callback, read the SSO identity captured in `mapProfileToUser`, and — if the
 * email maps to an existing user — start recovery (inbox-verification email + redirect to the
 * "check your email" page) instead of the generic error. Parity with handleSsoCallback's
 * email-match → startSsoRecovery branch. Live now that the `[...all]` route is mounted (its handler
 * wraps `auth.handler` in `runWithSsoRequestContext`).
 */
/** The endpoint context Better Auth passes to a `hooks.before`/`hooks.after` middleware handler. */
export type AuthHookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/**
 * Plain-handler form of {@link ssoRecoveryAfter}. Exported so the composition root (auth.ts) can run
 * it alongside other after-hooks (e.g. the failed-auth audit) in Better Auth's single `hooks.after`
 * slot — passing the already-built context straight through, rather than calling the wrapped
 * middleware (which would re-run `createInternalContext` + the middleware `use` chain).
 */
export const ssoRecoveryAfterHandler = async (ctx: AuthHookContext): Promise<void> => {
  const provider = resolveSsoIdentityProvider(ctx);
  if (!provider) return; // not an SSO callback

  // Only act on Better Auth's account-collision redirect (handleOAuthUserInfo returns
  // "account not linked" → the callback redirects to <errorURL>?error=account_not_linked).
  const responseHeaders = (ctx.context as { responseHeaders?: { get(name: string): string | null } })
    .responseHeaders;
  if (!responseHeaders?.get("location")?.includes("error=account_not_linked")) return;

  const identity = getPendingSsoIdentity();
  if (!identity) return; // identity not captured → fall through to the default error redirect

  let recoveryPath: string;
  let existingUserId: string | undefined;
  let callbackUrl = "";
  try {
    const existingUser = await prisma.user.findUnique({
      where: { email: identity.email },
      select: LINKED_SSO_LOOKUP_SELECT,
    });
    if (!existingUser) return; // no existing account → genuine error, leave the default redirect
    existingUserId = existingUser.id;

    try {
      callbackUrl = ((await getOAuthState()) as { callbackURL?: string } | null)?.callbackURL ?? "";
    } catch {
      // No OAuth state available → recovery still works with an empty callback URL.
    }

    recoveryPath = await startSsoRecovery({
      existingUser,
      provider,
      account: { provider, providerAccountId: identity.providerAccountId, type: "oauth" },
      callbackUrl,
    });
  } catch (error) {
    // ENG-2558: this runs in `hooks.after`, where anything but an APIError escapes to better-call's
    // router and becomes a 500 with an empty body. Starting recovery fails for ordinary operational
    // reasons (SMTP down, the per-recipient cap on the recovery email reached by a user retrying
    // sign-in, a missing secret), so land on the recovery-failure page instead. Infrastructure errors
    // (the user lookup) are caught too: no retry owns them here, and propagating one is that same 500.
    logger.error(
      { ...loggableError(error), authPath: ctx.path, provider, userId: existingUserId },
      "SSO recovery could not start; redirecting to the recovery-failure page"
    );
    throw ctx.redirect(getSsoRecoveryFailureRedirectUrl(callbackUrl));
  }

  // Replace the ?error=account_not_linked redirect with the verify-before-link recovery flow.
  throw ctx.redirect(new URL(recoveryPath, WEBAPP_URL).toString());
};

export const ssoRecoveryAfter = createAuthMiddleware(ssoRecoveryAfterHandler);

/**
 * Where a rejected SSO sign-up lands instead of the login page, for the reasons another page can do
 * something about: the sign-up form explains the Cloud domain block, and the setup page asks for the setup
 * token of an instance without an administrator (ENG-7531).
 */
const REJECT_REDIRECT_PATHS = new Map<string, string>([
  [SIGNUP_EMAIL_DOMAIN_BLOCKED_ERROR_CODE, "/auth/signup"],
  ["setup_token_required" satisfies TSsoProvisioningRejectReason, "/setup/signup"],
]);

/**
 * Request hook (`hooks.after`) that sends a rejected SSO sign-up to the page in `REJECT_REDIRECT_PATHS`.
 * When `user.create.before` rejects (throws, aborting the insert), Better Auth finishes the OAuth callback
 * with an error redirect carrying the reason code. We detect our own reject reason — stashed in the same
 * request scope — and rewrite that redirect to `<path>?error=<code>`; the page reads the param and shows
 * the localized message.
 *
 * Keyed on the stashed reason rather than Better Auth's error string (which is minified/version-
 * fragile), so it fires only for those reasons. Mutually exclusive with the account-not-linked
 * recovery above — that path matches an existing user and never reaches `user.create`. Composed
 * after the failed-auth audit (`after-auth-hooks.ts`), so the audit still records the attempt before we redirect.
 */
// oxlint-disable-next-line typescript/require-await -- Better Auth middleware returns a promise, and the redirect below is thrown
export const ssoSignupRejectRedirectAfterHandler = async (ctx: AuthHookContext): Promise<void> => {
  const reason = getSsoSignupRejectReason();
  const path = reason && REJECT_REDIRECT_PATHS.get(reason);
  if (!path) return;

  // The gate rejected the sign-up, so whatever redirect Better Auth set here is an error redirect —
  // replace it wholesale. If nothing set a location, there's nothing to rewrite.
  const responseHeaders = (ctx.context as { responseHeaders?: { get(name: string): string | null } })
    .responseHeaders;
  if (!responseHeaders?.get("location")) return;

  // Appended, not resolved with `new URL`, which would drop the path of an instance under a custom subpath.
  throw ctx.redirect(`${trimTrailingSlashes(WEBAPP_URL)}${path}?error=${reason}`);
};

export const ssoSignupRejectRedirectAfter = createAuthMiddleware(ssoSignupRejectRedirectAfterHandler);

/**
 * Request hook (`hooks.after`) for an SSO sign-up that joined through its invite. The callback URL is that
 * invite's page, and the sign-up has already spent the invite (ENG-8359), so the page would answer "Invite
 * not found" to someone who just joined. Send them to the app. Only a redirect to the invite page is
 * rewritten; an error redirect stays as it is.
 */
export const spentInviteRedirectAfterHandler = (ctx: AuthHookContext): void => {
  if (!isSsoInviteSpent()) return;

  const responseHeaders = (ctx.context as { responseHeaders?: { get(name: string): string | null } })
    .responseHeaders;
  const location = responseHeaders?.get("location");
  // Built as the sign-up form builds it, so a WEBAPP_URL with a trailing slash or a path still matches.
  const invitePagePath = new URL(`${WEBAPP_URL}/invite`).pathname;
  if (!location || new URL(location, WEBAPP_URL).pathname !== invitePagePath) return;

  throw ctx.redirect(new URL(WEBAPP_URL).toString());
};
