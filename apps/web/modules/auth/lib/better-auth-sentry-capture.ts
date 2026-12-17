import "server-only";
import { BetterAuthError } from "@better-auth/core/error";
import * as Sentry from "@sentry/nextjs";
import { isAPIError } from "better-auth/api";
import { IS_PRODUCTION, SENTRY_DSN } from "@/lib/constants";
import type { getBetterAuthRequestContext } from "./better-auth-request-context";
import type { TOAuthStateCookieDiagnosis } from "./oauth-state-cookie-diagnosis";
import { TWO_FACTOR_UNREADABLE_CODE } from "./two-factor-error-codes";

/**
 * `StateError` codes whose events are client- or timing-caused, and so are not actionable in Sentry
 * (ENG-2471). `StateError extends BetterAuthError` and carries a stable `code`, which is what we match
 * on — never the message, which is not a contract.
 *
 * Read from the throw sites in `better-auth/dist/state.mjs`, **for the strategy we actually run**. That
 * matters more than it sounds: the file has two branches that throw different codes for the same
 * underlying cause, and reading the wrong one inverts the conclusions. Better Auth picks the strategy
 * from `!!options.database || !!options.secondaryStorage`, and `auth.ts` sets BOTH — so it resolves to
 * `"database"` and the cookie branch never executes here. Noted as both deliberately: dropping Redis
 * alone would not flip it back.
 *
 * | code | thrown when (database strategy) | actionable? |
 * | --- | --- | --- |
 * | `state_mismatch` | no verification record for this `state` — purged after its 10-minute TTL, already consumed, or never issued — or the parsed state is past `expiresAt` | no — **suppressed** |
 * | `state_not_found` | the callback carried no `state` — **never reaches this gate on 1.7**, see below | kept |
 * | `state_security_mismatch` | the state does not match the stored one, or the signed `state` cookie fails verification ("State not persisted correctly") | **yes**, kept |
 * | `state_generation_error` | the adapter could not write the verification row | **yes**, kept — a real fault |
 * | `state_invalid` | undecryptable state — **cookie branch only, unreachable on this config** | kept; suppressing a code that never fires buys nothing |
 *
 * `state_not_found` is kept out of the set, but on 1.7 that choice is **inert**, and the honest reason
 * is worth recording because an earlier draft of this comment got it wrong in both directions.
 *
 * Verified live against 1.7.0: an OAuth callback with no `state` never produces a `StateError` at all.
 * The callback route short-circuits before `parseGenericState` is reached
 * (`better-auth/dist/api/routes/callback.mjs:72-76`):
 *
 * ```js
 * if (!state) { c.context.logger.error("State not found", error); throw c.redirect(`…error=state_not_found`); }
 * ```
 *
 * That second argument is the OAuth `error` *query parameter*, not an `Error`, so our `cause` lookup
 * finds nothing, the Sentry gate's `cause &&` is already false, and the event is logged without a
 * `stateErrorCode`. It was therefore never captured — this code is not part of the over-capture problem,
 * and the `StateError` carrying it (`state.mjs:90`) is unreachable from this route. Listing it here or
 * omitting it changes nothing today; it stays omitted so that if upstream ever routes it through the
 * logger as a real `StateError`, it pages rather than being silently dropped by a stale allow-list.
 *
 * Worth knowing separately, because it is a gap this PR does not close: that makes an IdP which stops
 * echoing `state` — a provider-wide sign-in outage — produce **no Sentry event whatsoever**, only that
 * log line. Independent of this change, and not fixable from this gate.
 *
 * `state_security_mismatch` carries the load this gate deliberately does not take on, and it is mixed:
 *
 * - A second sign-in started in the same browser while the first is still at the identity provider (a
 *   second tab, a stale authorize URL): the state cookie is a single slot, so the newer flow overwrites
 *   it and the older callback finds the wrong value. Benign, and the residual noise this code still
 *   carries. Until ENG-3314 a user who spent 5–10 minutes at the IdP landed here too, because the
 *   cookie expired at 300s against a 10-minute state; `auth.ts` now gives it the state's full lifetime,
 *   so a slow sign-in that runs out of time expires with the state, on `state_mismatch`.
 * - It is also where a `BETTER_AUTH_SECRET` divergence across replicas surfaces, because the signed
 *   cookie cannot be verified with a different secret. That is a genuine outage and must keep paging.
 * - And it is the shape a forged or mixed-up callback takes.
 *
 * The error itself cannot separate those three, which is why ENG-2471 deferred the decision rather than
 * guessing. The callback request can: since ENG-6692 the route diagnoses its state cookie
 * (oauth-state-cookie-diagnosis.ts) and the capture carries it as the `auth.state_cookie` tag —
 * `signature_invalid` for a secret split, `state_differs` for an overwritten flow, `absent` for an expired
 * or dropped cookie. Measure with that tag before suppressing any of them: suppressing a signal before
 * measuring it is how ENG-2037 left this shape behind in the first place.
 *
 * One security-visible consequence, stated rather than left implicit: a *replayed* callback — the same
 * `state` presented again after the legitimate flow consumed it — also lands on `state_mismatch`, so
 * replay attempts stop being visible in Sentry. That is judged acceptable because the replay fails
 * closed (the record is single-use, and the authorization code is single-use at the IdP too), so this is
 * a loss of visibility into a *failed* attempt, not of a control. The events remain in the application
 * log with their `stateErrorCode`, which is where a campaign would show up as volume.
 *
 * What suppression costs, stated narrowly. Two shapes produce `state_mismatch` for *real* login
 * failures, and this gate hides both from Sentry:
 *
 * 1. **Runtime:** a Redis eviction, flush, or failover to an empty replica drops in-flight verification
 *    records. Arrives as a trickle or a burst, mid-operation.
 * 2. **Deploy-time, and the worse of the two:** replicas that do not share one Redis. The record is
 *    written by the pod that started the flow and looked up by whichever pod serves the callback, and
 *    that lookup is the *first* check in the database branch — before the signed-cookie check. So a
 *    split-Redis deployment fails 100% of SSO sign-ins while the state cookie still verifies perfectly
 *    (the secret is shared even when the store is not), which keeps it off `state_security_mismatch` and
 *    squarely on the code we suppress. It also lands exactly when someone is watching Sentry rather than
 *    the logs.
 *
 * A *hard* Redis outage is not in this class — `secondary-storage.ts` rethrows on connect failure, which
 * is not a `StateError`, so it still pages.
 *
 * The suppressed events stay at `error` in the application log with `stateErrorCode` and the request's
 * `authPath`, so they are greppable — and `stateErrorCode` is load-bearing rather than convenient here,
 * because upstream logs every state error under the same "Failed to parse state" message. What is
 * missing is the alert: there is no log-based rule on that field today, so a burst is discoverable
 * rather than announced, which for shape 2 means a total outage nobody is paged for. Tracked separately;
 * this gate cannot fix it.
 */
const UNACTIONABLE_STATE_ERROR_CODES: ReadonlySet<string> = new Set(["state_mismatch"]);

/**
 * The `StateError` code carried by a logged cause, or undefined when it is not one.
 *
 * Extracted once and used for BOTH the log context and the Sentry gate, so a suppressed event stays
 * queryable by the same value that suppressed it — the log is the only place these survive, and an
 * upstream message string is not something to build an alert on.
 *
 * Deliberately reads only `code`, never the error's `details`, which holds the raw `state` value: that
 * is a single-use credential for the in-flight OAuth flow and has no business in a log line.
 */
export const getStateErrorCode = (cause: Error | undefined): string | undefined => {
  if (!(cause instanceof BetterAuthError)) return undefined;
  const { code } = cause as { code?: unknown };
  return typeof code === "string" ? code : undefined;
};

/**
 * Fails CLOSED on purpose: anything not positively identified as an unactionable code is still
 * captured. A wrong answer here should add noise, never silence a genuine fault.
 */
const isUnactionableStateError = (code: string | undefined): boolean =>
  code !== undefined && UNACTIONABLE_STATE_ERROR_CODES.has(code);

/**
 * Capture a Better Auth `error`-level log to Sentry, but only when it is a GENUINE internal fault.
 *
 * Split out of `betterAuthLogger.log` rather than inlined: the three stacked conditions below carried
 * most of that function's branching, and the decision "does this page?" is a separate concern from
 * "how is this logged". Behaviour is unchanged — the gate, its order, and the tag set are the same.
 *
 * Skips handled rejections: a bare string code (no Error), a client-facing APIError, or a
 * client/timing-caused OAuth `StateError` (ENG-2471) — so Sentry stays actionable (see the reason-split
 * on `betterAuthLogger` and UNACTIONABLE_STATE_ERROR_CODES). The one APIError captured is ours, answered
 * when a hook can't read a user's 2FA setup (`TWO_FACTOR_UNREADABLE`, a 500): it means a wrong key or
 * damaged data. It carries no `cause`, its message is the fixed one it answers with, and its `code` is
 * tagged so the issue can be found by it. Better Auth's own 500 APIErrors stay out: some carry the raw
 * error as their `cause`, which Sentry would send with them.
 */
export const captureInternalAuthFault = (
  cause: Error | undefined,
  stateErrorCode: string | undefined,
  request: ReturnType<typeof getBetterAuthRequestContext>,
  oauthStateCookie: TOAuthStateCookieDiagnosis | undefined
): void => {
  if (!SENTRY_DSN || !IS_PRODUCTION) return;
  if (!cause || isUnactionableStateError(stateErrorCode)) return;
  const apiErrorCode = isAPIError(cause) ? (cause.body as { code?: unknown } | undefined)?.code : undefined;
  if (isAPIError(cause) && apiErrorCode !== TWO_FACTOR_UNREADABLE_CODE) return;

  // ENG-2259: Better Auth's router logs a non-APIError as `(e.name, e)` and discards the endpoint
  // (`better-auth/dist/api/index.mjs:210`), so a bare capture arrives with no transaction, URL or
  // route — which is why FORMBRICKS-183 sat at ~242 events untriageable. Tags don't affect grouping,
  // so the issue stays one issue with `auth.path` as a facet.
  Sentry.captureException(cause, {
    tags: {
      component: "better-auth",
      ...(request && { "auth.path": request.path, "http.method": request.method }),
      // ENG-6692: `state_security_mismatch` is four causes behind one throw (oauth-state-cookie-diagnosis.ts),
      // one of them a secret split across replicas. A tag rather than a fingerprint, so FORMBRICKS-17B
      // stays one issue and the split shows as a facet.
      ...(oauthStateCookie && { "auth.state_cookie": oauthStateCookie }),
      ...(typeof apiErrorCode === "string" && { "auth.error_code": apiErrorCode }),
    },
    // No `extra`. Forwarding `message` was considered and dropped: `redactEmailsInLogMessage` strips
    // emails and nothing else, so a plugin logging `error("… <token> …", err)` would put that token in
    // Sentry verbatim — while the message adds nothing, being either the error's own name or a
    // sentence accompanying the Error already captured here. Keeping Sentry to `Error`-or-nothing is
    // what makes the header note above stay true.
  });
};
