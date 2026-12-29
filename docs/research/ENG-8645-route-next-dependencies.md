# ENG-8645: Per-route inventory of Next.js dependencies

Research note. Snapshot: `origin/main` at `e196a11b37` (2026-12-29). Next 16.3.3, React 19.2.6, better-auth 1.7.0.
Script: [`ENG-8645-route-next-deps.mjs`](./ENG-8645-route-next-deps.mjs) (same directory). Every number below comes from it unless a file and line is cited.

## Answer

There are **389 route files** under `apps/web/app` (388 `route.ts`, 1 `route.tsx`).

- **Almost no route file imports a Next runtime API itself.** 3 handler files reference `NextRequest`/`NextResponse` as values, 3 call `headers()`, 1 calls `cookies()`, 5 call `redirect()`/`notFound()`, none call `after()` or `next/cache`.
- **Almost every route reaches one through shared code.** 367 routes reach `after()`, 375 reach `headers()`, and all of that traffic goes through **seven functions in six files**. Fix those and 347 routes (89%) have no Next runtime call left.
- **Classification:** 6 move unchanged, 347 need only the shared shims, 33 need a shared shim plus a route-local one, 3 need a rewrite (`revalidatePath`).
- **Two process-wide prerequisites** sit under everything: 386 routes load a module that imports `server-only` (throws in plain Node unless started with `--conditions=react-server`), and 385 load `next/server`, so `next` stays an installed dependency until those imports are removed.
- **The dangerous failures are silent.** Outside a Next request, `headers()` and `after()` throw, but four of the seven shared call sites catch the error and degrade: IP rate limits collapse to one shared identity, and audit events are dropped. Only the session read fails loudly (HTTP 500).

## How to read the numbers

Two graphs are computed from the same parse, because "tied to Next" means two different things:

- **Load graph (module level).** The files Node must evaluate when the route file is imported: value imports, re-exports, side-effect imports, literal `import()`. This is what decides whether the process starts. It over-counts behaviour: importing a file that contains `after` does not mean the route calls it.
- **Call graph (symbol level).** From the route's exports, follow references to top-level declarations through import bindings and re-exports. A Next API counts only when a reachable declaration references its binding in a value position. This is what decides what a shim must provide.

**Direct** means the reference is in the route file itself, or in the module it re-exports its HTTP methods from (the `modules/**/route.ts` pattern used by v2 and the EE contacts API). **Transitive** means it is only in shared modules.

Trees: `api/internal` is `app/api/internal/**`. The `app/api/(internal)/**` route group serves `/api/<x>`, not `/api/internal`, so its 8 non-gateway routes are in "other". "gateway-auth" is `envoy-auth`, `traefik-auth` and `api/v3/gateway/token`. "other" also holds the 5 `(redirects)` routes, 3 `.well-known` routes, the Stripe webhook, 2 Google Sheets routes and the `v1/feedback-records` proxy.

## 1. Per-tree tables

### 1a. Load graph: the module is evaluated

Cells are `direct / transitive only`.

| tree | files | `next/server` | `next/headers` | `next/cache` | `next/navigation` | `react` | `server-only` |
|---|---|---|---|---|---|---|---|
| api/internal | 176 | 0 / 176 | 0 / 176 | 0 / 4 | 0 / 3 | 0 / 176 | 0 / 176 |
| api/v3 | 123 | 1 / 122 | 0 / 123 | 0 / 0 | 0 / 7 | 0 / 123 | 0 / 123 |
| api/v2 | 26 | 11 / 14 | 0 / 25 | 0 / 0 | 0 / 0 | 0 / 25 | 0 / 25 |
| api/v1 | 31 | 3 / 28 | 2 / 28 | 0 / 0 | 0 / 0 | 0 / 30 | 0 / 30 |
| api/auth | 6 | 1 / 5 | 0 / 6 | 0 / 0 | 0 / 1 | 0 / 6 | 0 / 6 |
| api/mcp | 1 | 0 / 1 | 0 / 1 | 0 / 0 | 0 / 1 | 0 / 1 | 0 / 1 |
| storage | 1 | 0 / 1 | 0 / 1 | 0 / 0 | 0 / 0 | 0 / 1 | 0 / 1 |
| gateway-auth | 3 | 2 / 1 | 0 / 3 | 0 / 0 | 0 / 0 | 0 / 3 | 0 / 3 |
| health | 2 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 1 |
| other | 20 | 4 / 15 | 2 / 17 | 0 / 0 | 5 / 0 | 0 / 19 | 1 / 19 |
| **all** | **389** | **22 / 363** | **4 / 380** | **0 / 4** | **5 / 12** | **0 / 384** | **1 / 385** |

Only `health/route.ts` and `api/v2/health/route.ts` load none of these. `server-only` is imported by 821 distinct files on these load graphs; `next/server` by 43, `next/headers` by 22. A typical route loads 733 workspace modules (median) and its call graph touches 426.

Most direct `next/server` imports in v2 are `import { NextRequest }` used only as a type. They load the module but call nothing; the call graph below ignores them.

### 1b. Call graph: the binding is referenced from reachable code

Cells are `direct / transitive only`. `NextReq/Res` counts value uses only (`new`, `instanceof`, `NextResponse.json`, `NextResponse.redirect`).

| tree | files | `NextReq/Res` value | `after()` | `headers()` | `cookies()` | `next/cache` | `next/navigation` | React `cache()` |
|---|---|---|---|---|---|---|---|---|
| api/internal | 176 | 0 / 0 | 0 / 176 | 0 / 176 | 0 / 11 | 0 / 3 | 0 / 0 | 0 / 176 |
| api/v3 | 123 | 0 / 0 | 0 / 123 | 0 / 122 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 123 |
| api/v2 | 26 | 0 / 0 | 0 / 23 | 0 / 24 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 25 |
| api/v1 | 31 | 0 / 0 | 0 / 29 | 2 / 28 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 30 |
| api/auth | 6 | 1 / 5 | 0 / 2 | 0 / 3 | 0 / 2 | 0 / 0 | 0 / 1 | 0 / 6 |
| api/mcp | 1 | 0 / 0 | 0 / 1 | 0 / 1 | 0 / 1 | 0 / 0 | 0 / 0 | 0 / 1 |
| storage | 1 | 0 / 0 | 0 / 1 | 0 / 1 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 1 |
| gateway-auth | 3 | 0 / 0 | 0 / 3 | 0 / 1 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 3 |
| health | 2 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| other | 20 | 2 / 0 | 0 / 9 | 1 / 16 | 1 / 3 | 0 / 0 | 5 / 0 | 0 / 19 |
| **all** | **389** | **3 / 5** | **0 / 367** | **3 / 372** | **1 / 17** | **0 / 3** | **5 / 1** | **0 / 384** |

This table leaves out call sites that are reachable **only through the Better Auth instance** (`modules/auth/lib/auth.ts#auth`), except for the 13 routes that drive an auth flow (anything other than `auth.api.getSession`). The instance's config object references database hooks and e-mail callbacks that call `cookies()` and `after()`; they run on sign-in, sign-up and similar flows, not on a session read. Counting them puts `cookies()` at 1 / 354 and `after()` at 0 / 376. Whether Better Auth can fire one of those hooks during `getSession` (for example on a session refresh) was not verified.

Two other Next APIs appear once each: `userAgent()` from `next/server` (the v1 and v2 client `user` routes, one shared handler) and `ImageResponse` from `next/og` (`api/v1/client/og/route.tsx`). `server-only` has no call-graph meaning: it acts at load time (1a).

Also relevant to an adapter: **363 routes read `req.nextUrl`**, nearly all inside five shared files (`app/api/v3/lib/api-wrapper.ts:155`, `api-wrapper-input.ts`, `app/lib/api/with-api-logging.ts:246`, `app/lib/api/client-rate-limit.ts`, `app/middleware/endpoint-validator.ts`). 14 route-specific files read it themselves.

## 2. Choke points

### 2a. The shared carriers of a Next runtime call

Each row is a function that references the Next API. "Routes" is the number of route files whose call graph reaches it (auth-only reachability excluded as in 1b).

| # | Carrier | Next API | Routes | By tree | What it does outside a Next request |
|---|---|---|---|---|---|
| 1 | `lib/utils/client-ip.ts#getClientIpFromHeaders` | `headers()` | 365 | internal 176, v3 122, v1 29, v2 24, other 14 | `requestHeaders ?? (await headers())` in a try/catch (lines 131-144). Throws inside, logs an error, returns `UNTRUSTED_CLIENT_IP`. |
| 2 | `modules/ee/audit-logs/lib/request-metadata.ts#getAuditRequestMetadata` | `headers()` | 363 | internal 176, v3 122, v1 29, v2 23, other 13 | Same optional-argument pattern in a try/catch (lines 26-36). Returns unknown IP and user agent. |
| 3 | `lib/authorization/context.ts#scheduleChecksPerRequestObservation` | `after()` | 361 | internal 176, v3 123, v1 29, v2 22, other 11 | try/catch around `after()` (lines 160-175). The authorization histogram observation is lost; the decision is unaffected. |
| 4 | `modules/ee/audit-logs/lib/handler.ts#queueAuditEvent` | `after()` | 359 | internal 176, v3 122, v1 29, v2 23, other 9 | `Promise.try(() => after(...))` (line 128). The promise rejects; callers log and continue (`with-api-logging.ts:237`). **The audit event is not written.** |
| 5 | `modules/auth/lib/session.ts#getBetterAuthSession` | `headers()` | 355 | internal 176, v3 122, v1 30, v2 6, other 21 | `auth.api.getSession({ headers: await headers() })` (line 59). The error is rethrown: **HTTP 500 on every session-authenticated request.** |
| 6 | `lib/utils/locale.ts#findMatchingLocale` | `headers()` | 73 | internal 34, v3 23, v2 6, v1 5, other 5 | No guard of its own. Reached from `app/lib/pipelines.ts#sendToPipeline` (try/catch, locale becomes undefined, lines 17-23) and `lingodotdev/language.ts#getLocale` (unguarded, when there is no session). |
| 7 | `lib/feedback-source/mapping-reconciliation.ts#scheduleFeedbackSourceReconciliation` | `after()` | 8 | internal 3, v3 3, v1 1, mcp 1 | Not read. |

Rows 1, 2 and 6 already accept or could accept a `Headers` argument, and every wrapper holds the request. Rows 3, 4 and 7 need one thing: a function that runs a callback after the response is sent.

The call into carrier 1 that matters most for burst traffic is `modules/core/rate-limit/helpers.ts:121`: `applyIPRateLimit` calls `getClientIpFromHeaders()` with no argument. It is live on 46 routes, 29 of them v1 and 7 v2. Moved without a shim, every client request hashes to the one untrusted identity (or is let through uncounted where `skipUntrustedClient` is set).

### 2b. The wrappers that lead to those carriers

"Routes" counts route files whose call graph includes the helper. A route can pass through several.

| Helper | File | Routes | By tree | Its own use of Next |
|---|---|---|---|---|
| `withV3ApiWrapper` | `app/api/v3/lib/api-wrapper.ts` | 305 | internal 176, v3 122, other 6, gateway 1 | `NextRequest` as a type only. Reads `req.nextUrl.pathname` (line 155). Reaches carriers 3 (through `withAuthorizationSurface`), 4 (through `queueV3AuditLog`), 5 (through `authenticateV3Request` in `api-wrapper-access.ts:62`). |
| `withV1ApiWrapper` | `app/lib/api/with-api-logging.ts` | 35 | v1 29, v2 6 | `NextRequest` as a type only. Reads `req.nextUrl.pathname` (lines 246, 338) to pick route type, auth method and rate limit. Reaches carriers 1, 3, 4, 5. |
| `authenticatedApiClient` / `apiWrapper` | `modules/api/v2/auth/authenticated-api-client.ts`, `api-wrapper.ts` | 16 | v2 16 | No Next import. API-key only, so no session read. Reaches carriers 2 and 4 (audit log) and 3. |
| `authenticateRequest` (v1) | `app/api/v1/auth.ts` | 341 | internal 176, v3 122, v1 29, v2 6, other 8 | `NextRequest` as a type only. Used by the v3 wrapper for API keys as well. |
| `getSession` | `modules/auth/lib/session.ts` | 355 | internal 176, v3 122, v1 30, v2 6, other 21 | `headers()` (carrier 5), React `cache()`, `server-only`. |
| `auth` (Better Auth instance) | `modules/auth/lib/auth.ts` | 355 | same as `getSession` | `server-only`. Installs `nextCookies()` from `better-auth/next-js` (line 259), which imports `next/headers` at run time on every `/get-session` call. See 5c. |
| `withAuthorizationSurface` | `lib/authorization/context.ts` | 361 | internal 176, v3 123, v1 29, v2 22, other 11 | `after()` (carrier 3), React `cache()`. |
| `applyIPRateLimit` | `modules/core/rate-limit/helpers.ts` | 46 | v1 29, internal 8, v2 7, auth 1, mcp 1 | None itself; calls carrier 1 with no argument. |

`getSession` is reachable from 30 v1 routes and 6 v2 routes because `withV1ApiWrapper` contains the session branch. At run time the client routes use `AuthenticationMethod.None` and the management routes use API keys (`with-api-logging.ts:242-268`), so only the 7 integration routes and the "both" management routes read a session. Static analysis cannot see that split.

### 2c. Process-wide ties

| Tie | Reach | Behaviour in plain Node (verified, see 5b) | Fix |
|---|---|---|---|
| `server-only` | 386 routes load it, 821 importing files | Throws at import. | Start Node with `--conditions=react-server` (resolves to an empty module), or alias the package. One setting, no code change. |
| React `cache()` | 384 routes, 168 call sites | Returns a pass-through wrapper: the function runs on every call. Same result under `--conditions=react-server`. | None needed for correctness. Per-request deduplication is lost: `getSession`, `getOrganization`, `getEnterpriseLicense` and similar run once per call instead of once per request. Not measured. Note that `lib/authorization/context.ts` already documents that `cache()` does not memoize in route handlers (comment at line 247), so this may match today's behaviour. |
| `next/server` import | 385 routes | `NextRequest`, `NextResponse`, `userAgent` work standalone. | Keep `next` installed as a library until the imports are gone. |
| `req.nextUrl` | 363 routes, 5 shared files | Works on a `NextRequest` built from a Web `Request`. | The adapter passes `new NextRequest(request)`, or the wrappers switch to `new URL(req.url)`. |

## 3. Classification

Rules, applied by the script in this order:

1. **Rewrite**: the call graph reaches `next/cache`. `revalidatePath()` invalidates the Next app's own cache; from another process there is nothing to invalidate, so the call has to become a message to the Next app or go away.
2. **Shim, route-local**: the route reaches a Next API at a site that is not one of the seven shared carriers, or it drives a Better Auth flow.
3. **Shim, shared only**: every Next API the route reaches is at a shared carrier.
4. **Unchanged**: the call graph reaches no Next runtime API. React `cache()`, `server-only`, type-only `NextRequest` and `req.nextUrl` do not count here: they are covered by 2c for every route at once.

"Shim" names: **`after()`** is a post-response task hook. **`headers()` / `cookies()`** is a per-request context (AsyncLocalStorage) that the adapter fills, or the function takes the request's headers as an argument. **`NextRequest/NextResponse` value** means keep importing them from `next/server` or replace with `Response.json` / `Response.redirect`. **`redirect()/notFound()`** throw control-flow errors that a wrapper must translate into a 307 or 404.

| tree | files | unchanged | shim: shared only | shim: shared + route-local | shim: route-local only | rewrite |
|---|---|---|---|---|---|---|
| api/internal | 176 | 0 | 161 | 12 | 0 | 3 |
| api/v3 | 123 | 0 | 123 | 0 | 0 | 0 |
| api/v2 | 26 | 2 | 23 | 1 | 0 | 0 |
| api/v1 | 31 | 0 | 27 | 3 | 1 | 0 |
| api/auth | 6 | 0 | 0 | 3 | 3 | 0 |
| api/mcp | 1 | 0 | 0 | 1 | 0 | 0 |
| storage | 1 | 0 | 1 | 0 | 0 | 0 |
| gateway-auth | 3 | 0 | 3 | 0 | 0 | 0 |
| health | 2 | 2 | 0 | 0 | 0 | 0 |
| other | 20 | 2 | 9 | 6 | 3 | 0 |
| **all** | **389** | **6** | **347** | **26** | **7** | **3** |

The 347 "shared only" routes are listed per file in Appendix A. The other classes are listed here.

#### Rewrite (3)

| route file | tie |
|---|---|
| `api/internal/responses/[responseId]/route.ts` | `revalidatePath()` in `app/api/internal/responses/lib/operations.ts#revalidateSurveyPages` |
| `api/internal/responses/[responseId]/tags/[tagId]/route.ts` | `revalidatePath()` in `app/api/internal/responses/lib/operations.ts#revalidateSurveyPages` |
| `api/internal/surveys/[surveyId]/route.ts` | `revalidatePath()` in `app/api/internal/surveys/[surveyId]/lib/operations.ts#saveSurveyOperation` |

#### shim: shared + route-local (26)

| route file | route-local ties | reached only through an auth flow |
|---|---|---|
| `(redirects)/environments/[environmentId]/[...path]/route.ts` | redirect()/notFound() @ GET |  |
| `(redirects)/environments/[environmentId]/route.ts` | redirect()/notFound() @ GET |  |
| `(redirects)/legacy-organization-settings/[workspaceId]/[[...path]]/route.ts` | redirect()/notFound() @ GET |  |
| `(redirects)/marketing-links/[[...path]]/route.ts` | redirect()/notFound() @ marketingLinksRoute; redirect()/notFound() @ handleMarketingRedirect; cookies() @ getActiveOrganizationIdForUser; cookies() @ getActiveWorkspaceIdForUser |  |
| `(redirects)/organizations/[organizationId]/route.ts` | redirect()/notFound() @ GET; cookies() @ GET |  |
| `api/(internal)/unify-feedback/sources/csv/import/route.ts` | NextRequest/NextResponse value @ POST; NextRequest/NextResponse value @ buildCsvImportErrorResponse |  |
| `api/auth/[...all]/route.ts` | NextRequest/NextResponse value @ withBody | after(), better-auth nextCookies plugin, cookies() |
| `api/auth/saml/callback/route.ts` | redirect()/notFound() @ POST; NextRequest/NextResponse value @ withBody |  |
| `api/auth/sso/recovery/complete/route.ts` | NextRequest/NextResponse value @ getHandler; NextRequest/NextResponse value @ postHandler; NextRequest/NextResponse value @ withBody; NextRequest/NextResponse value @ buildRefusalResponse; NextRequest/NextResponse value @ buildFailedRecoveryResponse; after() @ completeSsoRecovery; cookies() @ consumeAttributionProperties |  |
| `api/internal/invites/acceptances/route.ts` | after() @ acceptInviteOperation |  |
| `api/internal/password-reset-requests/route.ts` | headers() @ requestPasswordResetOperation; after() @ requestPasswordResetOperation | after(), better-auth nextCookies plugin, cookies() |
| `api/internal/password-resets/route.ts` | headers() @ completePasswordResetOperation | after(), better-auth nextCookies plugin, cookies(), headers() |
| `api/internal/setup-token-verifications/route.ts` | cookies() @ verifySetupTokenOperation |  |
| `api/internal/signups/route.ts` | cookies() @ createSignup; cookies() @ readSetupProofCookie; cookies() @ issueSignupIntentCookie; after() @ createSignup; headers() @ signUpUserSafely | after(), better-auth nextCookies plugin, cookies() |
| `api/internal/users/me/deletion-requests/route.ts` |  | after(), better-auth nextCookies plugin, cookies() |
| `api/internal/users/me/password-resets/route.ts` | headers() @ requestPasswordResetOperation | after(), better-auth nextCookies plugin, cookies(), headers() |
| `api/internal/users/me/two-factor/enrollment/confirmation/route.ts` | after() @ afterTwoFactorChange; headers() @ refuseAfterReclaim; headers() @ readSessionTokenToKeep; headers() @ confirmPendingSetup | after(), better-auth nextCookies plugin, cookies() |
| `api/internal/users/me/two-factor/enrollment/route.ts` | headers() @ startSetup | after(), better-auth nextCookies plugin, cookies(), headers() |
| `api/internal/users/me/two-factor/removal/route.ts` | after() @ afterTwoFactorChange; headers() @ proveSecondFactor; headers() @ disableWithBetterAuth; headers() @ readSessionTokenToKeep; headers() @ verifySecondFactor | after(), better-auth nextCookies plugin, cookies() |
| `api/internal/verification-emails/route.ts` | headers() @ resendVerificationEmailOperation; after() @ resendVerificationEmailOperation; cookies() @ pairSignupIntentCookie | after(), better-auth nextCookies plugin, cookies() |
| `api/internal/workspaces/[workspaceId]/deletions/route.ts` | cookies() @ rememberActiveWorkspace |  |
| `api/mcp/route.ts` |  | after(), better-auth nextCookies plugin, cookies() |
| `api/v1/client/[workspaceId]/responses/route.ts` | headers() @ POST |  |
| `api/v1/client/[workspaceId]/user/route.ts` | userAgent() @ POST |  |
| `api/v1/management/me/route.ts` | headers() @ GET |  |
| `api/v2/client/[workspaceId]/user/route.ts` | userAgent() @ POST |  |

#### shim: route-local (7)

| route file | route-local ties | reached only through an auth flow |
|---|---|---|
| `.well-known/oauth-authorization-server/[[...issuer]]/route.ts` |  | after(), better-auth nextCookies plugin, cookies(), headers() |
| `.well-known/openid-configuration/[[...issuer]]/route.ts` |  | after(), better-auth nextCookies plugin, cookies(), headers() |
| `api/auth/saml/authorize/route.ts` | NextRequest/NextResponse value @ GET; NextRequest/NextResponse value @ withBody |  |
| `api/auth/saml/token/route.ts` | NextRequest/NextResponse value @ withBody |  |
| `api/auth/saml/userinfo/route.ts` | NextRequest/NextResponse value @ withBody |  |
| `api/billing/stripe-webhook/route.ts` | headers() @ POST; NextRequest/NextResponse value @ POST |  |
| `api/v1/client/og/route.tsx` | next/og ImageResponse @ GET |  |

#### unchanged (6)

- `.well-known/oauth-protected-resource/[[...resource]]/route.ts`
- `api/(internal)/v1/hub/taxonomy-policy/route.ts`
- `api/v2/client/[workspaceId]/displays/route.ts`
- `api/v2/health/route.ts`
- `health/ready/route.ts`
- `health/route.ts`

Notes on these lists:

- **The three rewrites** all call `revalidatePath("/workspaces/<id>/surveys/<id>")` after a write, so the survey pages re-render. The handlers are otherwise ordinary v3-wrapper routes.
- **The 13 auth-flow routes** (`api/auth/[...all]`, `api/mcp`, two `.well-known` routes and nine `api/internal` account routes) call Better Auth for more than a session read. Better Auth then writes cookies through `nextCookies()` and the routes read them back through `cookies()`/`headers()` (`app/api/internal/users/me/two-factor/lib/session-cookies.ts:73` describes how Next merges the two). This is the hardest group: the shim has to merge `Set-Cookie` from two sources the way Next does. `api/mcp` and the `.well-known` routes are in the group because they pass the whole `auth` instance to a helper; they may only read. Not verified.
- **The five `(redirects)` routes** are page navigation, not API. They exist to call `redirect()`/`notFound()` and read the active-organization cookie. They probably stay in the Next app.
- **`NextRequest/NextResponse` value** ties are cosmetic: `NextResponse.json`, `NextResponse.redirect` and `new NextRequest` work outside a Next server (5b).
- **`api/v1/client/og/route.tsx`** renders an image with `next/og`. It loads no `server-only` module and no wrapper.

## 4. v1 and v2 routes by wrapper

**SDK** marks routes the browser and mobile SDKs call, checked against the endpoint strings in `packages/js-core/src`, `packages/sdk-core/src` and `packages/surveys/src`. "SDK?" marks client routes for which no caller was found in those three packages (older SDK versions and the link-survey page were not checked).

### `withV1ApiWrapper` (35 routes: 29 v1, 6 v2)

Client routes run with `AuthenticationMethod.None` and an IP rate limit; the wrapper decides this from `req.nextUrl.pathname`.

| Route | Methods | Traffic | Extra tie |
|---|---|---|---|
| `api/v1/client/[workspaceId]/environment` | GET | **SDK** environment sync | |
| `api/v2/client/[workspaceId]/environment` | GET | **SDK?** re-exports the v1 handler | |
| `api/v2/client/[workspaceId]/surveys/[surveyId]` | GET | **SDK** | |
| `api/v2/client/[workspaceId]/targeting` | GET | **SDK** | |
| `api/v1/client/[workspaceId]/displays` | POST | **SDK?** displays | |
| `api/v1/client/[workspaceId]/displays/[displayId]/response` | GET | **SDK** | |
| `api/v1/client/[workspaceId]/responses` | POST | **SDK?** responses | calls `headers()` itself (line 357) and `getClientIpFromHeaders()` with no argument (line 256) |
| `api/v1/client/[workspaceId]/responses/[responseId]` | PUT | **SDK** response update | |
| `api/v2/client/[workspaceId]/responses/[responseId]` | PUT | **SDK?** re-exports the v1 handler | |
| `api/v1/client/[workspaceId]/storage` | POST | **SDK** upload | |
| `api/v2/client/[workspaceId]/storage` | POST | **SDK?** re-exports the v1 handler | |
| `api/v1/client/[workspaceId]/user` | POST | **SDK** identification | `userAgent()` from `next/server` |
| `api/v2/client/[workspaceId]/user` | POST | **SDK** identification, same handler | `userAgent()` from `next/server` |
| `api/v1/integrations/{airtable,notion,slack}` and callbacks (7) | GET | dashboard, session auth | |
| `api/v1/management/**` except `me` (13) | mixed | API key (or session where the route allows both) | 6 read `req.nextUrl` for query parameters |
| `api/v1/webhooks`, `api/v1/webhooks/[webhookId]` | mixed | API key | the collection route reads `req.nextUrl` |

### `authenticatedApiClient` (16 routes, all v2, API key only)

`api/v2/management/**` (10), `api/v2/organizations/**` (4), `api/v2/me`, `api/v2/roles`. None serves the SDK. Their only shared ties are the audit log (`after()`, `headers()`) and the authorization surface (`after()`).

### No wrapper (6 routes)

| Route | Methods | Traffic | Ties |
|---|---|---|---|
| `api/v2/client/[workspaceId]/displays` | POST | **SDK?** displays | none: **moves unchanged** |
| `api/v2/client/[workspaceId]/responses` | POST | **SDK?** responses | own `getClientIpFromHeaders()` call (line 226); `sendToPipeline` reads the locale through `headers()` |
| `api/v2/client/[workspaceId]/creatives/events` | POST | **SDK** | `applyIPRateLimit` |
| `api/v1/client/og` | GET | link previews | `next/og` |
| `api/v1/management/me` | GET | API key or session | calls `headers()` itself, `getSession`, `applyRateLimit` |
| `api/v2/health` | GET | probes | none: moves unchanged |

(`api/v2/client/[workspaceId]/user` re-exports the v1 `user` handler and is counted under the v1 wrapper.)

For the burst-traffic routes the whole Next tie is: `req.nextUrl` in the wrapper, `after()` for the authorization histogram, and `headers()` for the client IP in `applyIPRateLimit`. The session branch of the wrapper is not taken for them.

## 5. Method notes

### 5a. How it was computed

`docs/research/ENG-8645-route-next-deps.mjs`, Node built-ins plus the TypeScript 5.9.3 compiler used as a parser only (`ts.createSourceFile`, no program, no type checker), taken read-only from the main checkout's `node_modules`. No install, build or test was run.

```
node docs/research/ENG-8645-route-next-deps.mjs --ts <checkout>/node_modules/typescript [--json out.json] [--md appendix.md]
```

- Route files: every `route.ts`, `route.tsx` or `route.js` under `apps/web/app`, including `.well-known` (389).
- Resolution: relative paths; `@/` to `apps/web/` (or to the package's own `paths` entry for files under `packages/*`); `@formbricks/<pkg>[/sub]` to `packages/<pkg>` through its `exports` map, with `dist/` mapped back to `src/`. Everything else is an external package and is not traversed. 2,643 modules parsed. 8 specifiers did not resolve, none of them source: generated Prisma client (4), `package.json` (2), a locale JSON, a CSS file.
- `import type`, `export type` and type-only specifiers are treated as erased.
- Traversal stops at a file whose first statement is `"use client"`. No route reaches one.
- Call graph: one node per top-level declaration. An identifier in a value position that names another top-level declaration or an import binding is an edge. `import * as ns` and literal `import()` make every export of the target live. Top-level statements of a file count as soon as any declaration in it is live.
- "Via auth instance": the call graph is run a second time with `modules/auth/lib/auth.ts#auth` not expanded. A call site that disappears is reachable only through the instance.
- Classification and the shared-carrier list are constants at the top of the script's run section.

### 5b. What was checked by running code

A probe script loaded Next 16.3.3 and React 19.2.6 from the main checkout in plain Node 26.15 (no Next server):

| Call | Result |
|---|---|
| `new NextRequest(request).nextUrl`, `.cookies` | works |
| `NextResponse.json`, `NextResponse.redirect`, `userAgent()` | work |
| `after()`, `headers()`, `cookies()` | throw "called outside a request scope" |
| `revalidatePath()` | throws "Invariant: static generation store missing" |
| `redirect()`, `notFound()` | throw `NEXT_REDIRECT` / `NEXT_HTTP_ERROR_FALLBACK;404` (the normal control-flow errors) |
| React `cache(fn)` | pass-through, `fn` runs on every call, with and without `--conditions=react-server` |
| `require("server-only")` | throws; succeeds with `--conditions=react-server` |

The "what it does outside a Next request" column in 2a combines these results with a reading of the cited lines. No route handler was executed.

### 5c. What the static analysis cannot see

- **Ties that are not imports.** `apps/web/proxy.ts` runs before every route: it resolves the trusted forwarding hop and writes `x-formbricks-client-ip` (line 161), sets `x-request-id` (line 176), and applies body limits and rewrites. `getClientIpFromHeaders` trusts only that header, so a server outside Next needs the same step in front of it. `next.config.mjs` `redirects()`, `rewrites()` and headers, `BASE_PATH` handling, and `instrumentation.ts` (Sentry and OpenTelemetry start-up) are in the same category. None is counted above.
- **Route segment config.** 17 route files export `runtime`, `dynamic` or `fetchCache`. They have no meaning outside Next; `fetchCache = "force-no-store"` on `api/auth/[...all]` and the streaming routes guards against Next's fetch cache, which a plain Node server does not have. The handler signature also assumes Next's `(request, { params: Promise<...> })`.
- **External packages.** Not traversed. Known Next-specific ones on the load graph: `better-auth/next-js` (371 routes; `nextCookies()` does `import("next/headers.js")` inside a try/catch on every `/get-session`, see `better-auth/dist/integrations/next-js.mjs`), `@sentry/nextjs` (383 routes), `@t3-oss/env-nextjs` (386 routes). Their behaviour without a Next server was not tested.
- **Which branch runs.** The graph says a call is reachable, not that it happens. Known over-counts: the session branch of `withV1ApiWrapper` on client and API-key routes (2b); carriers 1 and 2 when the caller passes headers explicitly (`getAuditRequestMetadata(req.headers)` in three places); audit logging when it is disabled.
- **Indirect calls.** A function reached only through a registry keyed by string, or through an object passed across a package boundary, is missed. Better Auth plugins and hooks are the main case; they are covered conservatively by the auth-instance rule.
- **Shadowing.** Identifiers are matched by name without scope analysis. A local variable named like a top-level declaration adds a false edge (over-count only).
- **Side-effect-only imports.** A file imported as `import "./x"` is on the load graph, but its top-level statements are not on the call graph unless one of its declarations is referenced.

### 5d. Not verified

- Whether Better Auth invokes the cookie-writing hooks during `getSession` on non-auth routes.
- Whether `api/mcp` and the two `.well-known` routes write cookies, or only read through the instance.
- The cost of losing React `cache()` deduplication per request, and whether it is in effect in route handlers today.
- `scheduleFeedbackSourceReconciliation` (carrier 7) and the nine route-local `after()`/`headers()`/`cookies()` sites were located, not read.
- Whether a missed post-response task matters for correctness anywhere other than the audit log.
- SDK callers outside the three packages searched (published older SDKs, mobile SDK repos).
- Fastify or Hono specifics. Nothing here depends on the choice: both can hand a Web `Request` to these handlers.

## Appendix A. Every route

Generated with `--md`. "shared shims" are the Next APIs reached only at the seven shared carriers. "route-local ties" are `API @ declaration` for everything else. "wrapper / helpers" lists only what the handler file imports directly.

| route file (under `apps/web/app/`) | methods | class | shared shims | route-local ties | via auth flow | wrapper / helpers imported by the handler |
|---|---|---|---|---|---|---|
| `api/internal/action-classes/[actionClassId]/route.ts` | PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/action-classes/[actionClassId]/surveys/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/action-classes/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/ai-translations/availability/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/ai-translations/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/api-keys/[apiKeyId]/route.ts` | PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/api-keys/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/charts/generate/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/contact-attribute-keys/[contactAttributeKeyId]/route.ts` | PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/contact-attribute-keys/[contactAttributeKeyId]/values/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/contact-attribute-keys/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/contact-directories/[directoryId]/route.ts` | GET PATCH | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/contact-directories/[directoryId]/targeted-surveys/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/contact-directories/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/contacts/[contactId]/activity/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/contacts/[contactId]/attributes/route.ts` | PUT | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/contacts/[contactId]/route.ts` | DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/contacts/imports/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/dashboards/[dashboardId]/access/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/dashboards/[dashboardId]/image-uploads/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/dashboards/[dashboardId]/page-access/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/dashboards/[dashboardId]/viewer-access/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/email-change-verifications/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/embedded-data/[embeddedDataId]/promotion/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/embedded-data/[embeddedDataId]/route.ts` | PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/embedded-data/[embeddedDataId]/usage/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/embedded-data/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/embedded-field-labels/route.ts` | PUT | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/feedback-datasets/[datasetId]/purge/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/feedback-datasets/[datasetId]/route.ts` | GET PATCH | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/feedback-datasets/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/feedback-records/[recordId]/route.ts` | GET DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/feedback-records/contact-lookups/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/feedback-records/search/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/feedback-sources/[feedbackSourceId]/imports/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/feedback-sources/[feedbackSourceId]/route.ts` | PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/feedback-sources/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/heic-conversions/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/integrations/[type]/channels/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/integrations/[type]/connection/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/integrations/[type]/route.ts` | PUT DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/integrations/[type]/spreadsheets/[spreadsheetId]/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/invites/[inviteId]/emails/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/invites/[inviteId]/route.ts` | PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/invites/[inviteId]/share-links/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/invites/acceptances/route.ts` | POST | shim: shared + route-local | after(), headers() | after() @ acceptInviteOperation |  | withV3ApiWrapper |
| `api/internal/invites/batches/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/invites/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/knowledge-graphs/[knowledgeGraphId]/default/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/knowledge-graphs/workspaces/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/languages/[languageId]/route.ts` | PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/languages/[languageId]/surveys/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/languages/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/license-checks/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/link-survey-pin-verifications/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/link-survey-verification-emails/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/matrix-questions/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/mcp-grants/[clientId]/route.ts` | PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/mcp-grants/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/members/[userId]/reactivate/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/members/[userId]/route.ts` | PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/members/me/route.ts` | DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/onboarding-invites/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/billing/checkout-sessions/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/billing/extra-workspaces/route.ts` | PUT | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/billing/hobby-subscriptions/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/billing/payment-issues/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/billing/payment-method-waits/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/billing/pending-plan-change/route.ts` | DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/billing/plan-changes/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/billing/plan-waits/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/billing/portal-sessions/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/billing/pro-trials/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/billing/setup-checkout-sessions/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/billing/setup-checkout-upgrades/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/billing/stripe-setups/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/billing/upgrade-charge-preview/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/brand-kits/[brandKitId]/copies/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/brand-kits/[brandKitId]/email-previews/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/brand-kits/[brandKitId]/image-uploads/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/brand-kits/[brandKitId]/route.ts` | GET PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/brand-kits/[brandKitId]/test-emails/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/brand-kits/[brandKitId]/workspaces/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/brand-kits/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/branding/route.ts` | PATCH | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/default-brand-kit/route.ts` | PUT | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/[organizationId]/route.ts` | PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/organizations/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/password-reset-requests/route.ts` | POST | shim: shared + route-local | after(), headers() | headers() @ requestPasswordResetOperation; after() @ requestPasswordResetOperation | after(), better-auth nextCookies plugin, cookies() | withV3ApiWrapper |
| `api/internal/password-resets/route.ts` | POST | shim: shared + route-local | after(), headers() | headers() @ completePasswordResetOperation | after(), better-auth nextCookies plugin, cookies(), headers() | withV3ApiWrapper |
| `api/internal/quotas/[quotaId]/response-count/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/quotas/[quotaId]/route.ts` | PUT DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/quotas/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/releases/latest/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/response-filter-options/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/responses/[responseId]/route.ts` | GET DELETE | rewrite | after(), headers() | revalidatePath() @ revalidateSurveyPages |  | withV3ApiWrapper |
| `api/internal/responses/[responseId]/tags/[tagId]/route.ts` | PUT DELETE | rewrite | after(), headers() | revalidatePath() @ revalidateSurveyPages |  | withV3ApiWrapper |
| `api/internal/retention-exemptions/[exemptionId]/revoke/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/retention-exemptions/[exemptionId]/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/retention-exemptions/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/retention-exemptions/survey-options/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/retention-health/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/retention-policies/route.ts` | GET PATCH | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/retention-runs/export/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/retention-runs/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/segments/[segmentId]/copies/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/segments/[segmentId]/route.ts` | GET PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/segments/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/setup-token-verifications/route.ts` | POST | shim: shared + route-local | after(), headers() | cookies() @ verifySetupTokenOperation |  | withV3ApiWrapper |
| `api/internal/signups/route.ts` | POST | shim: shared + route-local | after(), headers() | cookies() @ createSignup; cookies() @ readSetupProofCookie; cookies() @ issueSignupIntentCookie; after() @ createSignup; headers() @ signUpUserSafely | after(), better-auth nextCookies plugin, cookies() | withV3ApiWrapper |
| `api/internal/survey-invite-opens/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/survey-retention/[surveyId]/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/brand-kit/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/content/route.ts` | PUT | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/copies/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/displays/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/distributions/[distributionId]/stats/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/distributions/response-shares/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/draft/route.ts` | PUT | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/email-embed/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/example-responses/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/export/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/invite-contact-lookups/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/preview-emails/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/preview-survey/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/resets/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/responses/counts/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/responses/queries/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/route.ts` | PUT | rewrite | after(), headers() | revalidatePath() @ saveSurveyOperation |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/segment-invites/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/segment/resets/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/segment/route.ts` | PUT | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/suggested-collaborators/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/summary/queries/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/[surveyId]/translations/preview/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/generate/stream/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/import/stream/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/surveys/imports/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/tags/[tagId]/merge/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/tags/[tagId]/route.ts` | PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/tags/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/taxonomy/drafts/[draftId]/apply/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/taxonomy/drafts/[draftId]/discard/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/taxonomy/drafts/[draftId]/resume/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/taxonomy/drafts/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/teams/[teamId]/route.ts` | GET PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/teams/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/unsplash-photos/downloads/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/unsplash-photos/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/users/me/deletion-requests/route.ts` | POST | shim: shared + route-local | after(), headers() |  | after(), better-auth nextCookies plugin, cookies() | withV3ApiWrapper |
| `api/internal/users/me/notification-settings/route.ts` | GET PATCH | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/users/me/password-resets/route.ts` | POST | shim: shared + route-local | after(), headers() | headers() @ requestPasswordResetOperation | after(), better-auth nextCookies plugin, cookies(), headers() | withV3ApiWrapper |
| `api/internal/users/me/route.ts` | PATCH | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/users/me/two-factor/enrollment/confirmation/route.ts` | POST | shim: shared + route-local | after(), headers() | after() @ afterTwoFactorChange; headers() @ refuseAfterReclaim; headers() @ readSessionTokenToKeep; headers() @ confirmPendingSetup | after(), better-auth nextCookies plugin, cookies() | withV3ApiWrapper |
| `api/internal/users/me/two-factor/enrollment/route.ts` | POST | shim: shared + route-local | after(), headers() | headers() @ startSetup | after(), better-auth nextCookies plugin, cookies(), headers() | withV3ApiWrapper |
| `api/internal/users/me/two-factor/removal/route.ts` | POST | shim: shared + route-local | after(), headers() | after() @ afterTwoFactorChange; headers() @ proveSecondFactor; headers() @ disableWithBetterAuth; headers() @ readSessionTokenToKeep; headers() @ verifySecondFactor | after(), better-auth nextCookies plugin, cookies() | withV3ApiWrapper |
| `api/internal/verification-emails/route.ts` | POST | shim: shared + route-local | after(), headers() | headers() @ resendVerificationEmailOperation; after() @ resendVerificationEmailOperation; cookies() @ pairSignupIntentCookie | after(), better-auth nextCookies plugin, cookies() | withV3ApiWrapper |
| `api/internal/webhooks/[webhookId]/route.ts` | PUT DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/webhooks/[webhookId]/secret/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/webhooks/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/webhooks/test-deliveries/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/workflows/[workflowId]/email-previews/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/workflows/[workflowId]/published-version/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/workflows/[workflowId]/runs/[runId]/definition/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/workflows/[workflowId]/samples/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/workflows/[workflowId]/steps/[stepId]/secret-headers/[headerName]/route.ts` | PUT | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/workflows/[workflowId]/test-responses/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/workflows/[workflowId]/webhook-sample/route.ts` | DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/workspaces/[workspaceId]/brand-kits/[brandKitId]/css/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/workspaces/[workspaceId]/brand-kits/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/workspaces/[workspaceId]/default-brand-kit/route.ts` | PUT | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/workspaces/[workspaceId]/deletions/route.ts` | POST | shim: shared + route-local | after(), headers() | cookies() @ rememberActiveWorkspace |  | withV3ApiWrapper |
| `api/internal/workspaces/[workspaceId]/file-upload-limit/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/workspaces/[workspaceId]/route.ts` | GET PATCH | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/workspaces/[workspaceId]/segment-filter-surveys/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/internal/workspaces/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/action-classes/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/brand-kits/[brandKitId]/route.ts` | GET PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/brand-kits/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/charts/[chartId]/data/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/charts/[chartId]/duplicate/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/charts/[chartId]/route.ts` | GET PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/charts/fields/[field]/values/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/charts/fields/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/charts/preview/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/charts/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/contact-directories/[contactDirectoryId]/archive/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/contact-directories/[contactDirectoryId]/contact-attribute-keys/[contactAttributeKeyId]/route.ts` | GET PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/contact-directories/[contactDirectoryId]/contact-attribute-keys/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/contact-directories/[contactDirectoryId]/contacts/[contactId]/route.ts` | GET PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/contact-directories/[contactDirectoryId]/contacts/attribute-values/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/contact-directories/[contactDirectoryId]/contacts/bulk/route.ts` | PUT | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/contact-directories/[contactDirectoryId]/contacts/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/contact-directories/[contactDirectoryId]/restore/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/contact-directories/[contactDirectoryId]/route.ts` | GET PATCH | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/contact-directories/[contactDirectoryId]/segments/[segmentId]/route.ts` | GET PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/contact-directories/[contactDirectoryId]/segments/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/contact-directories/[contactDirectoryId]/targeted-surveys/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/contact-directories/[contactDirectoryId]/workspaces/[workspaceId]/route.ts` | PUT DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/contact-directories/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/creatives/[creativeId]/archive/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/creatives/[creativeId]/duplicate/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/creatives/[creativeId]/restore/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/creatives/[creativeId]/route.ts` | GET PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/creatives/[creativeId]/stats/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/creatives/pause/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/creatives/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/dashboards/[dashboardId]/charts/[chartId]/data/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/dashboards/[dashboardId]/duplicate/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/dashboards/[dashboardId]/filter-fields/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/dashboards/[dashboardId]/filters/[filterId]/values/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/dashboards/[dashboardId]/pages/[pageId]/route.ts` | PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/dashboards/[dashboardId]/pages/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/dashboards/[dashboardId]/route.ts` | GET PATCH PUT DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/dashboards/[dashboardId]/widgets/[widgetId]/route.ts` | GET PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/dashboards/[dashboardId]/widgets/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/dashboards/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/feedback-datasets/[datasetId]/dashboard-viewer-access/route.ts` | GET PUT | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/feedbackRecords/[[...path]]/route.ts` | GET POST PUT PATCH DELETE HEAD OPTIONS | shim: shared only | after() |  |  |  |
| `api/v3/feedbackRecords/token/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/knowledge-graphs/[knowledgeGraphId]/archive/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/knowledge-graphs/[knowledgeGraphId]/route.ts` | GET PATCH | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/knowledge-graphs/assignment-group/preview/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/knowledge-graphs/assignment-group/route.ts` | PATCH | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/knowledge-graphs/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/organizations/[organizationId]/member-attribute-keys/[keyId]/route.ts` | GET PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/organizations/[organizationId]/member-attribute-keys/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/organizations/[organizationId]/member-attributes/bulk/route.ts` | PUT | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/organizations/[organizationId]/member-attributes/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/organizations/[organizationId]/route.ts` | GET PATCH | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/responses/[responseId]/route.ts` | GET DELETE PATCH | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/responses/batch-delete/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/responses/batch-outcome/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/responses/count/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/responses/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/responses/validate/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/[surveyId]/archive/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/[surveyId]/blocks/order/route.ts` | PUT | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/[surveyId]/blocks/route.ts` | PATCH | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/[surveyId]/collaborator-candidates/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/[surveyId]/distributions/[distributionId]/archive/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/[surveyId]/distributions/[distributionId]/pause/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/[surveyId]/distributions/[distributionId]/publish/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/[surveyId]/distributions/[distributionId]/resume/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/[surveyId]/distributions/[distributionId]/route.ts` | GET PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/[surveyId]/distributions/[distributionId]/unarchive/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/[surveyId]/distributions/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/[surveyId]/invites/[inviteId]/revoke/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/[surveyId]/invites/[inviteId]/route.ts` | GET PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/[surveyId]/invites/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/[surveyId]/preview-link/reset/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/[surveyId]/preview-link/route.ts` | GET PATCH | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/[surveyId]/restore/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/[surveyId]/route.ts` | GET PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/[surveyId]/visibility/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/generate/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/templates/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/surveys/validate/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/taxonomy/assignments/[recordId]/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/taxonomy/automation/route.ts` | GET PATCH | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/taxonomy/generate/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/taxonomy/jobs/[jobId]/resume/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/taxonomy/jobs/[jobId]/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/taxonomy/refresh/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/taxonomy/topics/[topicId]/merge/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/taxonomy/topics/[topicId]/move/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/taxonomy/topics/[topicId]/route.ts` | PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/taxonomy/topics/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/taxonomy/weekly-additions/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/teams/[teamId]/dashboard-limits/route.ts` | GET PUT | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/unify-feedback/enrichment-status/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/unify-feedback/taxonomy/fields/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/unify-feedback/taxonomy/nodes/[nodeId]/records/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/unify-feedback/taxonomy/nodes/[nodeId]/route.ts` | PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/unify-feedback/taxonomy/runs/[runId]/record-counts/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/unify-feedback/taxonomy/runs/[runId]/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/unify-feedback/taxonomy/runs/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/unify-feedback/taxonomy/state/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/workflows/[workflowId]/archive/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/workflows/[workflowId]/disable/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/workflows/[workflowId]/duplicate/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/workflows/[workflowId]/enable/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/workflows/[workflowId]/route.ts` | GET PATCH DELETE | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/workflows/[workflowId]/sample/route.ts` | PUT | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/workflows/[workflowId]/steps/[stepId]/expected-response/route.ts` | PUT | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/workflows/[workflowId]/steps/[stepId]/test-request/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/workflows/[workflowId]/test-runs/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/workflows/[workflowId]/test/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/workflows/[workflowId]/unarchive/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/workflows/[workflowId]/webhook/[token]/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/workflows/[workflowId]/webhook/regenerate/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/workflows/[workflowId]/webhook/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/workflows/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/workflows/runs/[runId]/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/workflows/runs/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/workspaces/[workspaceId]/custom-css/route.ts` | GET PATCH | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/workspaces/[workspaceId]/route.ts` | GET PATCH | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v3/workspaces/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/v2/client/[workspaceId]/creatives/events/route.ts` | OPTIONS POST | shim: shared only | headers() |  |  |  |
| `api/v2/client/[workspaceId]/displays/route.ts` | OPTIONS POST | unchanged |  |  |  |  |
| `api/v2/client/[workspaceId]/environment/route.ts` | OPTIONS GET | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v2/client/[workspaceId]/responses/[responseId]/route.ts` | OPTIONS PUT | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v2/client/[workspaceId]/responses/route.ts` | OPTIONS POST | shim: shared only | after(), headers() |  |  | getClientIpFromHeaders |
| `api/v2/client/[workspaceId]/storage/route.ts` | OPTIONS POST | shim: shared only | after(), headers() |  |  | withV1ApiWrapper, applyRateLimit |
| `api/v2/client/[workspaceId]/surveys/[surveyId]/route.ts` | OPTIONS GET | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v2/client/[workspaceId]/targeting/route.ts` | OPTIONS GET | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v2/client/[workspaceId]/user/route.ts` | POST OPTIONS | shim: shared + route-local | after(), headers() | userAgent() @ POST |  | withV1ApiWrapper |
| `api/v2/health/route.ts` | GET | unchanged |  |  |  |  |
| `api/v2/management/contact-attribute-keys/[contactAttributeKeyId]/route.ts` | GET PUT DELETE | shim: shared only | after(), headers() |  |  | authenticatedApiClient |
| `api/v2/management/contact-attribute-keys/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | authenticatedApiClient |
| `api/v2/management/contacts/bulk/route.ts` | PUT | shim: shared only | after(), headers() |  |  | authenticatedApiClient |
| `api/v2/management/contacts/route.ts` | POST | shim: shared only | after(), headers() |  |  | authenticatedApiClient |
| `api/v2/management/responses/[responseId]/route.ts` | GET PUT DELETE | shim: shared only | after(), headers() |  |  | authenticatedApiClient |
| `api/v2/management/responses/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | authenticatedApiClient |
| `api/v2/management/surveys/[surveyId]/contact-links/contacts/[contactId]/route.ts` | GET | shim: shared only | after(), headers() |  |  | authenticatedApiClient |
| `api/v2/management/surveys/[surveyId]/contact-links/segments/[segmentId]/route.ts` | GET | shim: shared only | after(), headers() |  |  | authenticatedApiClient |
| `api/v2/management/webhooks/[webhookId]/route.ts` | GET PUT DELETE | shim: shared only | after(), headers() |  |  | authenticatedApiClient |
| `api/v2/management/webhooks/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | authenticatedApiClient |
| `api/v2/me/route.ts` | GET | shim: shared only | after(), headers() |  |  | authenticatedApiClient |
| `api/v2/organizations/[organizationId]/teams/[teamId]/route.ts` | GET PUT DELETE | shim: shared only | after(), headers() |  |  | authenticatedApiClient |
| `api/v2/organizations/[organizationId]/teams/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | authenticatedApiClient |
| `api/v2/organizations/[organizationId]/users/route.ts` | GET POST PATCH | shim: shared only | after(), headers() |  |  | authenticatedApiClient |
| `api/v2/organizations/[organizationId]/workspace-teams/route.ts` | GET POST PUT DELETE | shim: shared only | after(), headers() |  |  | authenticatedApiClient |
| `api/v2/roles/route.ts` | GET | shim: shared only | after(), headers() |  |  | authenticatedApiClient |
| `api/v1/client/[workspaceId]/displays/[displayId]/response/route.ts` | OPTIONS GET | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/client/[workspaceId]/displays/route.ts` | OPTIONS POST | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/client/[workspaceId]/environment/route.ts` | OPTIONS GET | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/client/[workspaceId]/responses/[responseId]/route.ts` | OPTIONS PUT | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/client/[workspaceId]/responses/route.ts` | OPTIONS POST | shim: shared + route-local | after(), headers() | headers() @ POST |  | withV1ApiWrapper, getClientIpFromHeaders |
| `api/v1/client/[workspaceId]/storage/route.ts` | OPTIONS POST | shim: shared only | after(), headers() |  |  | withV1ApiWrapper, applyRateLimit |
| `api/v1/client/[workspaceId]/user/route.ts` | POST OPTIONS | shim: shared + route-local | after(), headers() | userAgent() @ POST |  | withV1ApiWrapper |
| `api/v1/client/og/route.tsx` | GET | shim: route-local |  | next/og ImageResponse @ GET |  |  |
| `api/v1/integrations/airtable/callback/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/integrations/airtable/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/integrations/airtable/tables/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/integrations/notion/callback/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/integrations/notion/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/integrations/slack/callback/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/integrations/slack/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/management/action-classes/[actionClassId]/route.ts` | GET PUT DELETE | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/management/action-classes/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/management/contact-attribute-keys/[contactAttributeKeyId]/route.ts` | DELETE GET PUT | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/management/contact-attribute-keys/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/management/contact-attributes/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/management/contacts/[contactId]/route.ts` | DELETE GET | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/management/contacts/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/management/me/route.ts` | GET | shim: shared + route-local | headers() | headers() @ GET |  | applyRateLimit |
| `api/v1/management/responses/[responseId]/route.ts` | GET DELETE PUT | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/management/responses/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/management/storage/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/management/surveys/[surveyId]/route.ts` | GET DELETE PUT | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/management/surveys/[surveyId]/singleUseIds/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/management/surveys/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/webhooks/[webhookId]/route.ts` | GET DELETE | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/v1/webhooks/route.ts` | GET POST | shim: shared only | after(), headers() |  |  | withV1ApiWrapper |
| `api/auth/[...all]/route.ts` | GET POST | shim: shared + route-local | headers() | NextRequest/NextResponse value @ withBody | after(), better-auth nextCookies plugin, cookies() | authInstance |
| `api/auth/saml/authorize/route.ts` | GET | shim: route-local |  | NextRequest/NextResponse value @ GET; NextRequest/NextResponse value @ withBody |  |  |
| `api/auth/saml/callback/route.ts` | POST | shim: shared + route-local | headers() | redirect()/notFound() @ POST; NextRequest/NextResponse value @ withBody |  |  |
| `api/auth/saml/token/route.ts` | POST | shim: route-local |  | NextRequest/NextResponse value @ withBody |  |  |
| `api/auth/saml/userinfo/route.ts` | GET | shim: route-local |  | NextRequest/NextResponse value @ withBody |  |  |
| `api/auth/sso/recovery/complete/route.ts` | GET POST | shim: shared + route-local | headers() | NextRequest/NextResponse value @ getHandler; NextRequest/NextResponse value @ postHandler; NextRequest/NextResponse value @ withBody; NextRequest/NextResponse value @ buildRefusalResponse; NextRequest/NextResponse value @ buildFailedRecoveryResponse; after() @ completeSsoRecovery; cookies() @ consumeAttributionProperties |  | getSession |
| `api/mcp/route.ts` | POST | shim: shared + route-local | after(), headers() |  | after(), better-auth nextCookies plugin, cookies() |  |
| `storage/[workspaceId]/[accessType]/[...filePath]/route.ts` | GET DELETE | shim: shared only | after(), headers() |  |  | getSession, applyRateLimit |
| `api/(internal)/envoy-auth/[...path]/route.ts` | GET POST PUT PATCH DELETE HEAD OPTIONS | shim: shared only | after() |  |  |  |
| `api/(internal)/traefik-auth/[...path]/route.ts` | GET POST PUT PATCH DELETE HEAD OPTIONS | shim: shared only | after() |  |  |  |
| `api/v3/gateway/token/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `health/ready/route.ts` | GET | unchanged |  |  |  |  |
| `health/route.ts` | GET | unchanged |  |  |  |  |
| `(redirects)/environments/[environmentId]/[...path]/route.ts` | GET | shim: shared + route-local | headers() | redirect()/notFound() @ GET |  | getSession |
| `(redirects)/environments/[environmentId]/route.ts` | GET | shim: shared + route-local | headers() | redirect()/notFound() @ GET |  | getSession |
| `(redirects)/legacy-organization-settings/[workspaceId]/[[...path]]/route.ts` | GET | shim: shared + route-local | headers() | redirect()/notFound() @ GET |  | getSession |
| `(redirects)/marketing-links/[[...path]]/route.ts` | GET | shim: shared + route-local | headers() | redirect()/notFound() @ marketingLinksRoute; redirect()/notFound() @ handleMarketingRedirect; cookies() @ getActiveOrganizationIdForUser; cookies() @ getActiveWorkspaceIdForUser |  | getSession |
| `(redirects)/organizations/[organizationId]/route.ts` | GET | shim: shared + route-local | headers() | redirect()/notFound() @ GET; cookies() @ GET |  | getSession |
| `.well-known/oauth-authorization-server/[[...issuer]]/route.ts` | GET | shim: route-local |  |  | after(), better-auth nextCookies plugin, cookies(), headers() | authInstance |
| `.well-known/oauth-protected-resource/[[...resource]]/route.ts` | GET | unchanged |  |  |  |  |
| `.well-known/openid-configuration/[[...issuer]]/route.ts` | GET | shim: route-local |  |  | after(), better-auth nextCookies plugin, cookies(), headers() | authInstance |
| `api/(internal)/organizations/[organizationId]/usage/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/(internal)/surveys/[surveyId]/attachment-exports/[exportId]/download/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/(internal)/surveys/[surveyId]/attachment-exports/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/(internal)/surveys/[surveyId]/attachments/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/(internal)/surveys/[surveyId]/export/route.ts` | POST | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/(internal)/unify-feedback/sources/csv/import/route.ts` | POST | shim: shared + route-local | headers() | NextRequest/NextResponse value @ POST; NextRequest/NextResponse value @ buildCsvImportErrorResponse |  | getSession, applyRateLimit |
| `api/(internal)/v1/hub/taxonomy-policy/route.ts` | GET | unchanged |  |  |  |  |
| `api/(internal)/workspaces/[workspaceId]/integrations/[type]/route.ts` | GET | shim: shared only | after(), headers() |  |  | withV3ApiWrapper |
| `api/billing/stripe-webhook/route.ts` | POST | shim: route-local |  | headers() @ POST; NextRequest/NextResponse value @ POST |  |  |
| `api/google-sheet/callback/route.ts` | GET | shim: shared only | headers() |  |  | getSession |
| `api/google-sheet/route.ts` | GET | shim: shared only | headers() |  |  | getSession |
| `v1/feedback-records/[[...path]]/route.ts` | GET POST PUT PATCH DELETE HEAD OPTIONS | shim: shared only | after() |  |  |  |
