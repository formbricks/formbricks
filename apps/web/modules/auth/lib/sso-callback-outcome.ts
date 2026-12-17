import "server-only";
import { logger } from "@formbricks/logger";
import { SSO_PROVISIONING_REJECT_REASONS } from "./sso-provisioning-reject-reasons";

/**
 * Providers whose id may appear in an SSO callback outcome record (ENG-2551).
 *
 * An allow-list rather than a sanitising regex, because the provider id comes from the request path
 * and anyone can call `/api/auth/callback/<anything>`. A regex would bound the *shape* of the value
 * but not the number of distinct values, so it would hand a caller unbounded control over a log
 * field's cardinality — the thing that makes a log-based alert unusable. Anything unrecognised
 * buckets to `unknown`.
 *
 * Deliberately not imported from the SSO provider config: this module must not depend on the EE
 * surface, and the list answers a different question anyway ("what may we label") rather than "what
 * is registered on this instance".
 */
const SSO_CALLBACK_PROVIDER_IDS = new Set(["google", "github", "azuread", "openid", "saml"]);

/**
 * A callback path, capturing the provider id.
 *
 * Answers two questions: which provider a request is for, and — applied to a *redirect target* —
 * whether Better Auth is bouncing a `form_post` callback to its GET twin rather than concluding.
 */
const SSO_CALLBACK_PATH = /\/callback\/([^/?#]+)\/?$/;

/**
 * `success` and `failure` are the two an alert divides; `incomplete` is deliberately neither.
 *
 * A ratio of `failure / (success + failure)` stays meaningful only while both sides really are
 * completed sign-ins or broken ones. Verify-before-link recovery is neither — it ends on the "check
 * your inbox" page by design — so it gets its own value rather than being forced into one, and an
 * alert should exclude it explicitly.
 */
type SsoCallbackRecord = { outcome: "success" | "failure" | "incomplete"; reason?: string };

/**
 * Better Auth mints the session cookie only on a completed sign-in, which is why this is the success
 * signal rather than the redirect target: the success destination is the caller's `callbackURL` and
 * the failure destination its `errorCallbackURL`, and both are ordinary app pages here.
 */
const hasSessionCookie = (response: Response): boolean =>
  response.headers.getSetCookie().some((cookie) => cookie.includes("session_token"));

/**
 * Callback failure reasons that may be recorded verbatim (ENG-2551).
 *
 * This has to be an allow-list for the same reason the provider id does, and the reason is easy to
 * miss: Better Auth **echoes the inbound `error` query parameter** into its own redirect
 * (`api/routes/callback.mjs`, `if (error) redirectOnError(error, error_description)`). Any caller can
 * obtain a parseable `state` by starting a sign-in and then request
 * `/api/auth/callback/<id>?state=…&error=<anything>`, so the value that lands here is outside
 * attacker control only if we bound it to a known set. A charset regex would bound the *shape* of the
 * value but not the *number of distinct values*, which is the property an alert needs.
 *
 * Two consequences of that echo, both closed by bucketing to `other`: an outsider cannot inflate the
 * cardinality of this field, and cannot forge a specific reason to make a real outage look like
 * something else.
 *
 * Read from `better-auth/dist/oauth2/errors.mjs` (OAUTH_CALLBACK_ERROR_CODES), the two route-level
 * codes in `api/routes/callback.mjs`, the five `StateError` codes in `state.mjs`, and the codes this
 * app redirects with itself. A code that disappears upstream simply stops occurring; a new one
 * buckets to `other` until it is added, which is the safe direction.
 */
const SSO_CALLBACK_REASONS = new Set([
  // Better Auth OAUTH_CALLBACK_ERROR_CODES
  "account_already_linked_to_different_user",
  "email_does_not_match",
  "email_not_found",
  "email_not_verified",
  "invalid_code",
  "issuer_mismatch",
  "issuer_missing",
  "no_callback_url",
  "no_code",
  "nonce_binding_missing",
  "oauth_provider_not_found",
  "unable_to_get_user_info",
  "unable_to_link_account",
  // Better Auth callback route, and the codes its redirectOnError call sites pass. `internal_server_error`
  // is the important one and was found by smoke-testing rather than by reading the enum: stopping the
  // database mid-callback produces it, so it is the code an infrastructure outage actually arrives as.
  "invalid_callback_request",
  "internal_server_error",
  "invalid_payload",
  "invalid_profile",
  "missing_profile",
  "payload_expired",
  "user_creation_failed",
  // Better Auth StateError codes
  "state_generation_error",
  "state_invalid",
  "state_mismatch",
  "state_not_found",
  "state_security_mismatch",
  // Emitted by this app
  "OAuthAccountNotLinked",
  "account_not_linked",
  "invalid_scope",
  // The code Better Auth redirected with while the provisioning gate rejected by returning `false`
  // (ENG-2537). Kept because 5.4.x still emits it, and a self-hoster's logs outlive the upgrade.
  "unable_to_create_user",
  // Every reason the SSO provisioning gate refuses a sign-up with (ENG-2882). Spread rather than
  // re-listed so this cannot drift from the gate again — the last copy did, and the whole class
  // logged as `other`, which is what made "are these rejections correct?" unanswerable.
  //
  // These stay on the FAILURE side deliberately. A rejection is a correct decision per sign-up, so
  // the temptation is to score it as neither — but the operator-misconfiguration reasons in that set
  // (`missing_default_team_id`, `no_organization_found`) are exactly how a deploy that locks every
  // new user out presents, and ENG-2089 was that incident. Excluding them would blind the ratio
  // alert to the outage class it exists for. What was missing was never the severity; it was the
  // label that separates a policy working as intended from a gate that has started refusing
  // everyone.
  ...SSO_PROVISIONING_REJECT_REASONS,
]);

/**
 * Record the outcome of an SSO callback, so a total sign-in outage announces itself (ENG-2551).
 *
 * The problem this solves is that every SSO outage so far has had a *novel cause* and an *identical
 * symptom*. ENG-1800 (RFC 9207 `iss`), ENG-2555 (wrong `Account.issuer`), ENG-2750 (placeholder
 * issuer) and the suppressed `state_mismatch` class each needed their own diagnosis, and each ended
 * with the callback redirecting to `?error=…` instead of to the callbackURL. Alerting on causes means
 * adding a rule after every incident; alerting on the outcome covers the next one for free.
 *
 * ENG-2750 is why this exists at all: it failed 100% of Cloud Microsoft sign-ins for ~18 hours and
 * produced **no Sentry event**, because Better Auth logs that failure as a bare message with no
 * `Error` argument, so the capture gate above never has anything to capture. A log line keyed on a
 * stable field is what an alert can actually watch.
 *
 * Emits on success too: the useful alert threshold is a *ratio* ("failures exceed N% of callbacks
 * over 15 minutes"), which survives traffic swings, campaigns and quiet weekends in a way an
 * absolute count does not.
 *
 * Failures log at `warn`, not `error`. A single failed callback is routinely the user's own doing — a
 * stale tab, an expired state, a declined consent — and promoting each one to `error` would degrade
 * the signal this is meant to create. The alert keys on `ssoCallbackOutcome`, so the level is
 * presentation, not meaning.
 *
 * Never throws: observability must not be able to fail a sign-in that otherwise succeeded.
 */
/** A response that minted no session: either a named failure, or a flow that never claimed to sign in. */
const sessionlessOutcome = (target: URL): SsoCallbackRecord => {
  const error = target.searchParams.get("error");

  // `?error=` and a bare `?error` both read back as `""`. An error parameter that is present but
  // empty says something went wrong without saying what, so it belongs on the failure side.
  if (error !== null) {
    return { outcome: "failure", reason: SSO_CALLBACK_REASONS.has(error) ? error : "other" };
  }

  // No session and no error is neither: verify-before-link recovery ends exactly here, redirecting to
  // the "check your inbox" page on purpose (`ssoRecoveryAfterHandler`). Counting it as a failure would
  // inflate the ratio during a perfectly healthy flow, and as a success would claim a sign-in that did
  // not happen — so it is named and left out of both sides.
  return { outcome: "incomplete", reason: "no_session" };
};

/** The outcome carried by a redirect, or `null` when this redirect decides nothing. */
const redirectOutcome = (target: URL, response: Response): SsoCallbackRecord | null => {
  // `response_mode=form_post`: Better Auth 1.7 turns a POST callback into a 302 to the GET callback
  // *before* it validates state or exchanges the code (`api/routes/callback.mjs`), and
  // `legacy-sso-callback.ts` deliberately preserves that flow. Recording the hop would score every
  // form_post sign-in as one extra outcome, and — because the hop carries no `error` — it would score
  // it as a success, capping a totally broken form_post flow at a 50% failure ratio. The GET that
  // follows is the one that knows what happened, so say nothing here.
  if (SSO_CALLBACK_PATH.test(target.pathname)) return null;

  // A completed sign-in is the one thing that mints a session, and Better Auth decides that rather
  // than it being inferred from where the browser is sent next. That matters because the success
  // destination is the caller's `callbackURL` — `getSsoReturnToUrl` preserves its query string, so a
  // legitimate target like `/page?error=retry` exists — while the failure destination is the caller's
  // `errorCallbackURL` (`/auth/login` for every button here). Reading the `error` key off whichever
  // URL came back cannot tell those apart; the session cookie can.
  return hasSessionCookie(response) ? { outcome: "success" } : sessionlessOutcome(target);
};

export const recordSsoCallbackOutcome = (requestUrl: string, response: Response): void => {
  emitSsoCallbackRecord(requestUrl, (): SsoCallbackRecord | null => {
    // A 4xx/5xx on the callback is a failed sign-in too — this is how the SSO licence gate's 403 and
    // any unhandled 500 present, and neither redirects.
    if (response.status >= 400) return { outcome: "failure", reason: `http_${response.status}` };

    if (response.status < 300) {
      return hasSessionCookie(response)
        ? { outcome: "success" }
        : { outcome: "incomplete", reason: "no_session" };
    }

    // A redirect the browser cannot follow is a failed sign-in, not a quiet success. Both shapes below
    // would otherwise corrupt the ratio rather than merely lose detail: a missing `Location` counted as
    // success inflates the healthy side, and a malformed one threw into the outer catch, dropping the
    // callback from both sides.
    const location = response.headers.get("location");
    if (!location) return { outcome: "failure", reason: "missing_location" };

    // The catch guards the parse and nothing else: wrapping the classification too would relabel any
    // fault inside it as a malformed `Location`, which is a different and misleading claim.
    let target: URL;
    try {
      target = new URL(location, requestUrl);
    } catch {
      return { outcome: "failure", reason: "malformed_location" };
    }

    return redirectOutcome(target, response);
  });
};

/**
 * Record an SSO callback that threw rather than returning a response (ENG-2551).
 *
 * The most severe callback failure there is: the request never produces a redirect, Next answers 500,
 * and the user simply cannot sign in. Recording only responses would have left exactly that case
 * invisible to the alert this signal exists to feed.
 */
export const recordSsoCallbackThrow = (requestUrl: string): void => {
  emitSsoCallbackRecord(requestUrl, () => ({ outcome: "failure", reason: "exception" }));
};

/**
 * Shared emitter: resolves the provider from the path, applies the outcome, logs once. Never throws —
 * observability must not be able to fail a sign-in that otherwise succeeded, nor mask the original
 * error on the throwing path.
 */
const emitSsoCallbackRecord = (requestUrl: string, resolveOutcome: () => SsoCallbackRecord | null): void => {
  try {
    const path = new URL(requestUrl).pathname;
    // The internal path Better Auth actually serves. `mapLegacySsoCallbackRequest` has already
    // rewritten the pinned `/oauth2/callback/:id` form by the time a response exists, so matching the
    // internal shape covers both.
    const providerSegment = SSO_CALLBACK_PATH.exec(path)?.[1];
    if (!providerSegment) return;

    const provider = SSO_CALLBACK_PROVIDER_IDS.has(providerSegment.toLowerCase())
      ? providerSegment.toLowerCase()
      : "unknown";
    // `null` means "this request is not the one that decides the outcome" — see the form_post hop.
    const record = resolveOutcome();
    if (!record) return;
    const { outcome, reason } = record;

    const contextLogger = logger.withContext({
      source: "sso-callback",
      ssoCallbackOutcome: outcome,
      ssoProvider: provider,
      ...(reason ? { ssoCallbackReason: reason } : {}),
    });

    if (outcome === "failure") contextLogger.warn("SSO callback failed");
    else if (outcome === "incomplete") contextLogger.info("SSO callback did not complete a sign-in");
    else contextLogger.info("SSO callback succeeded");
  } catch {
    // A malformed URL is not worth failing or logging a sign-in over.
  }
};
