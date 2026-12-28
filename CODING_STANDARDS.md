# Coding Standards

Read at review time: the `code-review` skill's Standards pass and every reviewer apply this file to a diff.
It holds judgement calls. The design sections, "Existing Patterns" through "Input Limits", are also read
when planning a change, so a plan meets the same judgement calls a review checks. What an implementer needs
before the first line stays in `AGENTS.md`, and task process lives under `docs/agents/`. Where an ADR in
`docs/adr/` decides otherwise for its area, the ADR wins.

## Tooling and Review Scope

Apply the judgment calls below to the diff. Check the relevant tool output before repeating a finding:
Prettier owns formatting and import order; oxlint owns its enabled rules; schema freshness checks own
generated API drift. `packages/config-oxlint/` and each workspace's `oxlint.config.ts` define lint severity
and exceptions. A warning is still actionable when CI does not block it.

Static `unstable_cache` imports from `next/cache` are lint errors, and so are React component props that
are not read-only (`formbricks/prefer-read-only-props`). `pnpm workflow:check` enforces explicit
permission maps, called workflows included, write scopes only on jobs (never in the workflow-level map),
that every local `workflow_call` caller grants the scopes the called jobs ask for, and runner hardening
first for literal `ubuntu-*` runner labels, including version and architecture pins. Reviewers still judge whether requested token permissions are minimal and whether
runner choices outside this check need hardening.

`formbricks/no-tsx-unit-test` fails a `*.test.tsx`, `*.spec.tsx`, `*.test.jsx` or `*.spec.jsx` file,
except the grandfathered ones in `TSX_UNIT_TEST_ALLOWLIST` and a test in `packages/surveys` that imports
`__fixtures__/rendered-survey`; other `.tsx` and `.jsx` files are not its concern. The rule sees that
import only: rendering the whole survey, never one component with its children mocked, stays a review
check. `formbricks/no-loose-schema` fails a zod object schema that keeps unknown keys: `.loose()`,
`.passthrough()`, `z.looseObject()`, and `.catchall()` on a zod chain (one starting from a zod import, a
`ZName` schema or a local bound to either, or taking a zod schema) unless its argument is zod's `never()`.
`z.record()`, `z.any()`, `z.unknown()` and `z.json()` also accept any key and are not flagged, and a
schema extended from an open one (`.extend()`, `.merge()`) is open too: one that reaches a write's `data`
is a review check. Each allowlist in `packages/config-oxlint/base.mjs` only shrinks. An entry in
`LOOSE_SCHEMA_ALLOWLIST` carries the reason its schemas never reach a write's `data` as columns or
relations; in a shared types file, the one open schema carries a disable comment with that reason instead.
`formbricks/no-request-regexp` reports request input compiled into a regex only inside one file, and not
through a function's return value, `this.method(x)`, a call it does not know (`decodeURIComponent(x)`), a
request argument not named `req` or `request`, request headers or cookies, a route's `params`, a closure
declared before the value, or a same-file call chain longer than the walker's pass cap. Those, a pattern
loaded from a stored survey or filter, and a flow across files are review checks under "Security". The
rule's header comment in `packages/config-oxlint/plugins/formbricks.mjs` lists its other edges.

## The Review Gate

A review is a gate, not advice. Most findings human reviewers raise on merged PRs break a rule already in
this file, so the review blocks on them before a person looks.

- A finding that cites a rule in this file is **blocking**: it names the rule's section and the hunk that
  breaks it. The review passes only once every blocking finding is fixed. One that cannot be fixed in this
  PR goes under Open gaps with the reason, and stays blocking until a reviewer other than the author
  accepts it there. A smell or taste call that cites no rule is non-blocking and says so.
- A new or changed test is checked against the **red** rule under "Testing Guidelines": the reviewer
  reverts the line it guards (in a scratch copy when the review pushes nothing), runs it, and sees it fail.
  A test that cannot go red is fixed or deleted; it never waits under Open gaps. A review that could not
  run the tests says so and has not passed.
- A finding names its class, and the fix covers the class. A re-review repeats the sibling search ("A fix
  names its siblings") for each earlier finding instead of rechecking only the flagged line: most second
  review rounds were a variant the first fix left open.
- The PR description is reviewed like the code once it exists. Coverage rows, "still covered by" claims,
  the breaking-changes box and Open gaps are claims about the diff, and a claim the code contradicts is a
  finding.
- The ticket does not override this file. Where a ticket asks for something a rule here forbids, quote
  both and treat it as a blocking finding until the ticket's author decides.

## Conventions Awaiting Automated Enforcement

These remain review checks until their enforcement handles the repository's existing patterns:

- Redis cache keys use `createCacheKey.*` utilities. TanStack Query keys are client-side and follow their
  feature's own key factory.

## Quality Checklist

- Prefer `PascalCase` for React components and folders under `modules/`, `camelCase` for functions and
  variables, and `SCREAMING_SNAKE_CASE` for constants.
- Keep responsibilities focused; consolidate duplicated behavior when it has one reason to change.
- Follow React hooks rules, keep effects focused, and avoid unnecessary `useMemo`/`useCallback`.
- Prefer type inference and shared types from `@formbricks/types`. `any` is a lint error everywhere
  (`typescript/no-explicit-any`); in tests, type mocks with `vi.mocked(fn)` (`{ partial: true }` for a
  partial fixture) rather than casting. In apps/web, `mockedPrisma(prisma)`
  (`apps/web/lib/__mocks__/mocked-prisma.ts`) lets a mocked Prisma method return partial rows and included
  relations, and a mocked `$transaction` run its callback on a stand-in client, without `as never`.
- Keep components focused, avoid deep nesting, and ensure basic accessibility.
- A file stays under 40 KB, tests included. A change that pushes a file over the limit splits it along its
  responsibilities in the same PR. Aim for under 20 KB in a new file, but going over that target is not a
  finding. Generated files, locale files and lockfiles are exempt, and touching a file that is already over
  the limit does not oblige you to split it. Smaller test files are not free: each one loads
  our own modules again. In a large file, search first and read only the section you need.
- Context providers should guard against missing provider usage and use cleanup patterns that snapshot refs inside `useEffect` to avoid React hooks warnings.
- A control's enabled state comes from the permission the route checks, passed down from the server,
  not recomputed on the client. A control that looks editable and then fails on save is a finding.
- A change that replaces a mechanism (a tool, a library, a data-fetching path, a refactor) keeps every
  behaviour the old one carried, implicit ones included, or lists what it drops under Open gaps: config
  flags and overrides, cache revalidation and serialization, and the handling of missing or malformed
  input.
- One rule, one source. A rule enforced in two places (client and server validation, an allowlist copied
  from another module) reads one shared definition, or a test keeps the copies equal. A client that
  accepts what the server rejects is a finding.
- Prose follows the code. Docs, code comments, OpenAPI descriptions, ADRs, `AGENTS.md` and the PR
  description that describe behaviour the diff changes are updated in the same PR, and every path or
  symbol they name exists.

## Existing Patterns

- Before designing a piece, find the feature that already does something similar and build the new one the
  same way: module layout, API shape, UI components, tests.
- Extend what nearly fits (a prop, an option, a parameter) rather than copying it. UI reuses the components of
  similar-looking screens, found through the map in `docs/agents/ui-components.md`, so the design stays
  consistent. The pre-commit hook fails a new raw `<button>`, `<input>`, `<select>`, `<textarea>`, `<table>`
  or `<dialog>` in feature code (`formbricks/shared-ui-control`), except `<input type="hidden">` with no
  spread after it; review catches what it cannot see: a `div`
  acting as a control, a second modal, popover, tooltip or spinner, a copy of a shared component, and a file
  exempted in `RAW_CONTROL_FILES` whose reason does not hold.
- Add a new component or design pattern only when no existing one can carry the interaction. Say why in the
  plan and the PR.
- A bad pattern is the exception: name what is wrong with it and fix it. When the change already touches that
  code, the refactor ships in the same PR as its own commit; otherwise it becomes a Linear ticket.
- A fix names its siblings. Search for the same call, predicate or literal, then fix every copy in the same
  PR or list the ones left under Open gaps. A defect found in one place has usually been copied, and most
  follow-up fixes this year were the sibling the first fix missed.

## API Design

- New endpoints start internal ([ADR-0059](docs/adr/0059-internal-endpoints-live-outside-v3.md)):
  `/api/internal/<resource>`, session auth, no OpenAPI entry and no stability promise. Internal routes are
  v3 in everything but the contract, so they can change freely while the shape settles.
- An endpoint is promoted to public `/api/v3` once an external caller (an API key, an integration, an MCP
  tool that writes) needs it: it gains its OpenAPI contract and stability promise, and the app moves to the
  public route rather than keeping an internal twin. A feature built for external callers from day one
  starts public, as dashboards did ([ADR-0002](docs/adr/0002-the-app-uses-the-public-dashboard-api.md)).
- A public `/api/v3` operation ships with its MCP tool in the same PR, so agents can do what API keys can.
  Exceptions are allowed, such as hard deletes, when the PR names them and says why. "Adding a tool" in
  `docs/development/technical-handbook/mcp-server.mdx` covers the tool side.
- The route framework is in `AGENTS.md` under "Architecture & Patterns" and "API v3".
- Paths name resources, and each response uses the method and status code HTTP defines for the case. Writes
  that can race take the `updatedAt` compare-and-set (409 on mismatch); writes a retry could repeat are
  idempotent.
- A gate (sign-up policy, role floor, entitlement, PIN or single-use link, survey status, visibility) is one
  function that every entry point to the data calls, and the PR names the entry points it checked: server
  actions (callable directly, whatever the UI hides), `/api/v1`, `/api/v2`, `/api/v3`, the Better Auth
  endpoints mounted raw at `/api/auth/*` ([ADR-0017](docs/adr/0017-better-auth-native-endpoints-closed.md)),
  public client routes and `/storage`, MCP tools and API-key paths, and the write side of a read-gated
  module. A gate on fewer paths than reach the data is a finding, and so is a second copy of the predicate.
- A security check validates what is actually used. Input is normalized before it is checked, and
  content that is rendered or consumed later is checked on the output of the same transform the consumer
  runs, not on a separate parse of the raw input. A role or privilege grant rests on verified evidence (a
  signed token, a verified email), never on a value the caller controls. A lookup keyed by caller input
  uses `Object.hasOwn` or a `Map`, never `in`, which also matches inherited keys such as `__proto__`.
- Unknown query parameters and body keys are rejected with 400 at every nesting level: `.strict()` on nested
  objects too, and MCP tools register the schema, not its `.shape`. A dropped typo returns a confidently
  wrong answer.
- A change to a shared schema, the API wrapper, or a key's scope changes every route that uses it. A new 400
  or 422, a renamed `meta` field or a widened scope gets a breaking-change entry like any route edit. So
  does removing a released route or MCP tool, changing the type of a value already stored or emitted, and
  moving anything a caller stored (a webhook URL, a token, a config key); outside a major release the old
  one is deprecated beside the new one, not removed.
  Shipped mobile SDKs, js-core's cached environment state and the Zapier app read `/api/v1` and the client
  API without updating, so a field there is renamed only by adding the new one beside the old.
- Unreleased code has no compatibility obligation: released is the line, not merged. Self-hosters and Cloud
  production run published releases — prereleases included — and no workflow deploys `main` on merge, so a
  shape this PR introduces, one an unmerged PR it stacks on introduced, or one merged to `main` that no
  release contains has no consumer: rename, retype or delete it and update every caller in the same PR. An
  alias, deprecated re-export, fallback branch or data backfill for something no release has shipped is a
  finding, not diligence: it is dead weight in the next release, and the next reader has to work out which of
  the two copies is real. From the first release that ships the shape, the rules above apply.

## File Uploads and Downloads

Uploads:

- Binary files arrive as `multipart/form-data`.
- `Content-Length` is checked before reading and the stream is capped while reading: 413 past the cap.
- The type comes from the bytes (magic numbers, archive layout); the client's `Content-Type` and extension are
  only hints. An unsupported type is 415.
- The uploaded filename is display text: sanitize it before showing it, and build paths only from IDs the
  server generated.
- Files are processed in memory and dropped, unless the feature stores files by design.

Downloads:

- A `GET` returns the file's bytes with its exact `Content-Type`.
- `Content-Disposition: attachment` carries an ASCII `filename` fallback plus `filename*=UTF-8''…`
  (RFC 6266, RFC 8187), built from a sanitized name.
- Tenant data is sent with `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`.
- Spreadsheet cells can never evaluate as formulas. An xlsx cell is written as a typed text cell, never with a
  leading `'`: xlsx keeps the apostrophe as literal text. CSV cells pass through `sanitizeFormulaInjection`
  (`apps/web/lib/utils/file-conversion.ts`).

## Security

Each rule closes a vulnerability class that shipped and had to be fixed. Gates shared by every entry point
are under "API Design", caps on what a caller sends under "Input Limits", and tenant scoping under
"Database & Prisma Performance".

- **A link changes nothing the user is accountable for.** A `GET`, or any request a link, a prefetch or a
  mail scanner can send, changes no state the user is accountable for (logging it is fine). How a multi-step
  flow completes depends on its kind. Class: link-triggered account changes and login CSRF (ENG-3264,
  ENG-7310, ENG-7395).
  - An OAuth, OIDC or SSO callback, and any flow that links an identity or creates a session in the browser
    that started it, binds its completion to that browser (`state`, PKCE, a cookie set at the start). Bound
    that way, a callback may complete on the `GET` that returns from the IdP.
  - An emailed link (verification, recovery, invite) is short-lived and may be opened on another device
    than the one that asked for it. Opening it may prove the mailbox or set a proof cookie. The step that
    changes the account (link an identity, reset a password, accept an invite, change an email) is
    single-use and runs only through a `POST` from a confirmation page, so a scanner's `GET` changes
    nothing. A new emailed link creates no session on `GET`. The one that does, the SSO-recovery sign-in
    link (`apps/web/modules/ee/sso/lib/better-auth-recovery-signin.ts`), is the accepted exception: it
    stays usable until the recovery completes, is cancelled or expires, so a scanner cannot spend it; it
    signs an account in when the link is opened, unless the account has both a verified email and 2FA. For
    an unverified account the session comes before completion, which strips its local factors (ENG-2557),
    so a recovery abandoned after the link is opened leaves the session and the factors in place: the
    accepted residual risk. The identity link it leads to still needs the `POST` and the proof cookie.
- **No path creates a session weaker than the account requires.** Local paths (password, magic link,
  account recovery) go through the app's 2FA check. SSO relies on the IdP's MFA; a new SSO sign-in path
  verifies it from what the IdP asserts, where it sends it (`acr` / `amr` for OIDC, `AuthnContextClassRef`
  for SAML); the existing providers do not check them yet. An emailed link counts as one factor at most,
  so recovery sends an account that keeps its 2FA through the 2FA check; the one exception is an
  unverified account, which the recovery link signs in on open; completing recovery removes its local
  factors (ENG-2557). Class: 2FA bypass through an alternate sign-in path (ENG-7266).
- **A user-supplied regex on a shared process runs in a linear-time engine or not at all.** On the server,
  in workers and in jobs, a pattern from a survey, a filter or any request runs in RE2 with a program-size
  cap and a per-run work budget (`apps/web/modules/api/lib/linear-pattern-matcher.ts`), or is not
  evaluated: RE2 is linear in program size times input length, not free. A length cap is not ReDoS
  protection: a 20-character pattern can backtrack for minutes on a short input and block the event loop
  for every tenant on the process. A pattern from operator config (an environment variable, a constant) is
  not user-supplied, and input escaped to a literal (every metacharacter prefixed with `\`, as
  `escapeRegExp` does) is text, not a pattern. Code that runs only in the end user's own tab may use
  native `RegExp`, as `matchPatternWithRegExp` in `packages/surveys/src/lib/validation/validators.ts`
  does. Class: ReDoS (ENG-7109).
- **Caller data a library stores for us is bounded in our code.** OAuth state and authorization codes,
  rate-limit keys and verification records that a library writes to Redis or Postgres from request input
  have a size and lifetime cap set in our code (checked before the call, or a TTL we pass and verify), and a
  count cap where the library keeps several records per caller, as for any other input under "Input Limits".
  A library stores what it is given. Class: storage amplification from anonymous or low-privilege requests
  (ENG-6885, ENG-7396, ENG-7399).
- **A security setting passed to a dependency is tested against the real dependency.** For a TLS mode, a
  cookie flag, a CSP or an auth option, a regression test against the real dependency (an `integration`
  row, or an `e2e` step in `apps/web/playwright/api/auth/security.spec.ts` for response headers) asserts
  the effect: the flags in the `Set-Cookie` header, a refused plaintext connection. Where that cannot be
  automated, a one-time check is a `manual` row in the PR's Coverage table. An invalid or unrecognised
  value fails closed (at startup, where it is read from config) rather than falling back to a weaker
  default. Libraries silently ignore values they don't recognise, so a config that reads right proves
  nothing. Class: silently dropped security settings (ENG-7337).

## Input Limits

- Every dimension of user input has a hardcoded cap: body and file size, decompressed size and archive
  entries, rows, cells, characters per field, array length, nesting depth, records created, AI calls,
  tokens and wall time, concurrent jobs per user and per process.
- Caps are generous: far above real use, yet low enough that no request can exhaust memory, CPU, the database
  or AI spend. A cap that looks too high is fine; a dimension with no cap is the defect.
- Caps are named constants in one module per feature, as in
  `apps/web/modules/survey/import/qsf/limits.ts`, reusing the shared ones that already apply (the v3 array
  budget in `apps/web/app/api/v3/lib/array-budget.ts`).
- Each cap is enforced at the earliest boundary, before parsing or inflating where possible, has a test at the
  boundary, and fails with an error that names the limit (413 for size, 422 otherwise).
- A new or tighter cap applies to what the caller sends, on every write path to that field (create, update,
  add, duplicate, MCP). Rows already stored are read with the read schema, so a cap never makes an existing
  record unreadable or un-patchable: a name-only PATCH on a survey with 101 variables still succeeds.
- Unbounded database reads are covered under "Performance in Review" below.

## Errors

- Client input is validated (`safeParse`, a guarded decode) before any work, and its failures answer 400 or 422. Text bound for Postgres rejects `\u0000`, which Postgres refuses with a 500.
- An error is mapped by where it was raised, not by its class: throw a typed error at the input boundary. A
  `ValidationError` from a stored row, a 429 from a provider, or a storage failure is a server fault, logged
  at `error`.
- A `catch` that carries on names the errors it expects. Infrastructure errors (pool exhaustion, timeouts)
  propagate to the retry that owns them.
- Retries cover transient failures only (network errors, timeouts, 408, 429, 5xx), with backoff that
  honours `Retry-After` when present and a bounded number of attempts; other client errors are final. A
  timeout leaves the outcome unknown, so a retried write is idempotent, deduplicated, or first confirmed not
  to have committed. A call that reports failure in its return value is checked like one that throws.
- A security check fails closed: when it hits a cap, gets partial input or misses a header it relies on,
  it denies rather than treating the gap as a pass. Abuse limits stay closed when Redis is down
  ([ADR-0016](docs/adr/0016-abuse-limits-fail-closed.md)).
- Log a caught error through `loggableError` (`apps/web/lib/utils/loggable-error.ts`): its name and frames,
  never its message. A message can carry prompts, file text, OAuth codes or respondent answers.
  `pnpm lint` and CI reject raw logs inside a `catch` across the repo (`formbricks/loggable-error`).
  The pre-commit hook checks every line of the staged files it lints. Test files and two applied
  migrations listed in `packages/database/oxlint.config.ts` are exempt. Review still catches cases
  the rule cannot see, such as an error passed to a helper that logs it.
  The migration runner may append a fixed diagnostic from
  `PrismaCliTlsConfigError.logHint` through `failureSummary`.

## Performance in Review

Performance is an explicit review dimension, not something to discover in production. The bottlenecks that
have reached `main` — N+1 queries, embedding work that never finishes — were all visible in the diff that
introduced them, so every review of data access, of a loop over tenant data, or of an AI/embedding path looks
for them deliberately.

What to look for:

- **N+1 queries** — a query, AI call, or cross-service fetch issued inside a `for`/`map`/`Promise.all` over
  rows. One `findMany` with an `in` filter, an `include`, or a single grouped query replaces it.
- **Unbounded work** — a `findMany` with no `take`, a pagination or retry loop with no ceiling, or a whole
  table pulled into memory and filtered in JS. Bound it and push the filter into the query.
- **Missing indexes** — a new `where`/`orderBy` combination needs an index that serves it; see "Database &
  Prisma Performance" for the `createdAt` rule.
- **Uncached expensive calls** — embeddings, AI calls, and cross-service fetches repeated per request or per
  row belong behind `cache.withCache()` (see "Caching"), batched, or moved into a job.
- **Sequential awaits** — independent queries awaited one after another instead of `Promise.all`.
- **Client-side waterfalls** — the same data fetched twice, requests chained that do not depend on each
  other, or hundreds of calls fired from a loop where one batch request would do.
- **Render amplification** — one state change, interaction or parent update re-rendering a large subtree that
  does not depend on it: a context value rebuilt on every render, unstable props fed into a big list, state
  lifted higher than its readers. Point at the measured cost ("every keystroke re-renders all 500 rows"), not at
  a missing `useMemo` — the Quality Checklist still rules out memoization for its own sake.
- **Large-list rendering** — hundreds or thousands of rows rendered at once with no pagination or
  virtualization.

State the cost in terms of the data: "one query per response, so ~5k queries on a 5k-response survey" is
reviewable, "this might be slow" is not. Where the answer is genuinely unclear, ask the author for numbers
rather than guessing. `.coderabbit.yaml` carries the same checks as path instructions, so the automated review
raises them too — but that is a second pair of eyes, and its silence is not a pass.

## Database & Prisma Performance

- **Tenancy.** An id the caller supplies (URL segment, body field, action input, file key, the target of a
  `connect`) is resolved by a query filtered on the workspace or organization the caller was authorized
  for: `where: { id, workspaceId }`, `connect: { id_workspaceId }`. Authorizing the parent is not enough:
  most cross-tenant fixes shipped this year authorized the URL's workspace and then loaded a nested id
  alone. Columns the server owns (`archivedAt`, `organizationId`, `createdBy`) are omitted from create and
  update input, and a write's `data` never takes, as its columns or relations, the output of a zod schema
  that keeps unknown keys: those keys become relation writes and foreign keys (mass assignment, ENG-7127).
  Extra keys kept inside one JSON column's value are not mass assignment. `formbricks/no-loose-schema`
  flags such a schema where it is declared. For a write body with several references, the model is the
  reference manifest in `apps/web/app/api/v3/responses/lib/reference-manifest.ts` (ENG-2861).
- A check that guards a write (a limit, a status, ownership, `finished`, "first user") runs in the same
  transaction as the write, either on a row read `FOR UPDATE` or as the write's own `WHERE`
  (`DELETE … WHERE "archivedAt" IS NOT NULL`). A check read before the transaction is a race. Snapshots for
  audit logs and "previous value" diffs are read under that lock too.
- Inside an interactive transaction every query goes through `tx`; a query on the global `prisma` waits for
  a second pool connection and can deadlock the pool. A lock that guards a count also covers rows that can
  join the counted set while it waits.
- State outside Postgres races the same way. A read-modify-write on Redis or a third-party API is
  serialized across workers or replaced by one atomic write, or one conditional on the value it read (a
  lock alone does not do this once its lease can expire); idempotency makes a retry safe but does not
  prevent a lost update.
- `ON DELETE CASCADE` reaches only Postgres. Deleting a survey, response, contact, workspace, organization or
  account also deletes its storage objects (under the `workspaceId` prefix and the legacy `environmentId`
  one), its Hub records and its pending invites, and its test asserts those deletes.
- A query on a model with an `isActive` or `deletedAt` column filters on that column, unless it is meant to
  read inactive or deleted rows.
- `prisma.response.count()` takes a `where` only, never `skip` or `offset`.
- Prisma errors are classified by the guards in `@formbricks/database/errors`
  (`isPrismaKnownRequestError(error, PrismaErrorType.X)`, `isUniqueConstraintError`,
  `isForeignKeyConstraintError`, `getUniqueConstraintFields`, `prismaErrorMetaIncludes`), never by a
  standalone `error.code === "P2002"` or a `meta` read: `error.meta` is not public Prisma API and its shape
  differs by engine and adapter, so the guards are the one place that reads it. A branch on `error.code`
  inside an `instanceof Prisma.PrismaClientKnownRequestError` block that also handles the other codes may
  stay. Import Prisma only through `@formbricks/database/prisma`: a second `@prisma/client` copy makes every
  `instanceof` guard answer `false`, and oxlint's `no-restricted-imports` rejects the import outside
  `packages/database`. A package that must stay free of the client (`packages/workflows`) keeps its own
  duck-typed check, since importing the guards would create a build cycle.
- When stored data contradicts its type (a legacy row, a loosely typed draft), parse it where it is read
  from the database, with the read schema ("Input Limits"), so the type holds for every caller. A `?? []`
  guard at a call site that needs a lint-disable comment, because the type says the value is never
  missing, is a finding: the fix is the parse, not one guard per call site (formbricks#10107).
- Separate count and data queries and run in parallel (`Promise.all`).
- Prefer cursor pagination for large datasets.
- When filtering by `createdAt`, include indexed fields (e.g., `surveyId` + `createdAt`).

## Caching

- Use React `cache()` for request-level dedupe and `cache.withCache()` or explicit Redis for expensive data.

## Date and Time Rendering

- All user-facing dates and times must use shared formatting helpers instead of ad hoc `date-fns`, `Intl`, or `toLocale*` calls in components.
- Locale for display must come from the app language source of truth (`user.locale`, `getLocale()`, or `i18n.resolvedLanguage`), not browser defaults or implicit `undefined` locale behavior.
- Locale and time zone are different concerns: locale controls formatting, time zone controls the represented clock/calendar moment.
- Never infer a time zone from locale. If a product-level time zone source of truth exists, use it explicitly; otherwise preserve the existing semantic meaning of the stored value and avoid introducing browser-dependent conversions.
- Machine-facing values for storage, APIs, exports, integrations, and logs must remain stable and non-localized (`ISO 8601` / UTC where applicable).

## Testing Guidelines

Principles:

- Confidence over coverage. Test behavior and outcomes; avoid brittle implementation-detail tests.
- Prove a behavior at the cheapest level that can fail on it. An E2E test is not a stronger unit test; it
  has a different subject — the journey, not the logic.
- **An E2E test is paid on every PR, by everyone, forever.** The Playwright job is the critical path of the
  PR gate (as of Aug 2026: a ~13 min job, of which ~6 min is the Playwright step itself — the rest is
  install, build and boot — over ~110 tests and ~30 browser-minutes), and its wall clock can never drop
  below its slowest single test. Weigh that before adding one — sometimes the right answer is no test
  at this level.

Which level, concretely:

| The change                                                                      | The level                                                     |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| A new feature area, or a journey across several surfaces                        | One happy-path E2E + unit tests for its logic                 |
| Business logic, invariants, validation, derivation, permissions — anything pure | Unit test on the `.ts`                                        |
| A route's authorization, response shape, or query scoping                       | Unit or integration test on that route                        |
| The rows a write leaves, or a decision read from PostgreSQL or SpiceDB          | Integration test (`*.integration.test.ts`) on the service     |
| A DOM contract of the rendered survey: ARIA, live regions, keyboard handlers    | Component test in `packages/surveys`, rendering the real tree |
| A UI detail inside a feature that already has a happy-path spec                 | Neither — verify manually, say so in the PR                   |

A journey across several surfaces means something like survey list → editor → public survey → response,
where the behavior only exists once browser, survey bundle, and server are wired together. A spec whose
browser only clicks Save and then reads rows, or opens a page only to see which server decision it got,
is an integration test in disguise: call the service the button calls (the editor's draft save is
`updateSurveyDraft`) against the real database, and defer `after()` work with `integration/after.ts`.

The rendered survey is the one place a component test earns its keep. It ships into customer pages, so
its DOM is a contract: an error region that exists before the error, a control's `aria-describedby` that
resolves, a named form landmark. Those are proven in happy-dom by rendering the whole survey through
`packages/surveys/src/components/general/__fixtures__/rendered-survey.tsx`, never one component with its
children mocked. happy-dom follows a component's own `.focus()` call and runs its timers, but it cannot
judge tab order, layout or painting, it can disagree with a browser on which element a selector query
returns, and it cannot prove that something stays quiet for a delay. dom-accessibility-api also names
nothing from a placeholder. Those checks stay in Playwright, and the test says why. These tests render
survey-ui from its built `dist`: Turbo rebuilds it first in CI, but a local run of a survey-ui change, or
of a mutation made there to see a test go red, needs `pnpm --filter @formbricks/survey-ui build` first.

The spec filenames in `apps/web/playwright/` are the inventory of covered areas — check there before
concluding an area has no spec.

The PR's Coverage table names each row's level with one of six words, and the first three are claims a
reviewer can check: `unit (red on main)` fails against the old code, so it proves the bug existed;
`unit (mutation)` only fails if you break the fix, because the code under test is new; `unit (guard)` passes
either way, protecting against a future regression; `integration` (a test against a real database or
dependency: an `*.integration.test.ts`, or the cache and jobs packages' `cache-integration*.test.ts` and
`jobs-integration.test.ts`), `e2e` and `manual` say where the check ran. Every `unit`, `integration` and
`e2e` row names the test or spec it rests on, in the row or in a `Rerun:` line that names it — a bare
`pnpm test` names nothing. A `unit (red on main)` row is rerunnable from the `Rerun:` command, or names
its own where that differs; a `unit (mutation)` row names the mutated `file:line` a reviewer edits to turn
it red.

This raises a floor as well as lowering a ceiling. Every feature area ships a happy-path E2E, and an area
with none is a gap rather than a saving (Dashboards and Workflows are the current examples — ENG-2314). A
bug fix inside a feature that already has one almost never needs a second spec — the level still follows
the table above: journey behavior extends that spec, logic goes to a unit test, UI detail to manual QA.

Do:

- A test is done when it goes **red**: flip the line it guards (the permission argument, the tenant filter,
  the fix itself) and watch it fail. A test whose fixture already satisfies the assertion cannot go red: a
  synthetic schema in place of the real one, an input already invalid for another reason, a mock of the
  module under test, a mocked return value that already is the asserted output, or a call-site argument
  nobody asserts. Two more that cannot fail: a "nothing happened" check made before the timer that would
  make it happen, and a fixture row a cascade or a filter removes either way.
- A unit test over mocked Prisma proves the decision: that the code rejects or resolves, and which write it
  sends. That the write persists is an `integration` row's claim, not more mocks.
- E2E tests (Playwright): one spec per **feature area**, not per ticket and not per component. Default to
  adding assertions or a `test.step` to that area's existing spec in `apps/web/playwright`; a new
  `*.spec.ts` is for a feature area that has none, and it takes the area's name (`billing.spec.ts`).
  Follow the suite's own patterns — seed state through Prisma or `/api/v3` instead of clicking it into
  existence (`playwright/utils/accessibility.ts`), one journey per test with `test.step` phases
  (`settings-tags.spec.ts`), assertions at feature level (`survey-overview.spec.ts`) — and run the suite
  before opening a PR.
- E2E seeding: a spec that needs a survey and is not about building one gets it from `seedPublishedSurvey`
  in `apps/web/playwright/utils/seed.ts` (link or app, an element preset — `openText`, `kitchenSink`,
  `none` — or the spec's own legacy `questions` list), and a stored response from `seedResponse`, complete
  or partial. The helper writes the ownership and visibility columns every app-created survey carries
  (owner, by default the creator; visibility always `workspace`) and an app survey's trigger and private
  segment, so do not hand-roll a `prisma.survey.create`; when ownership would hand the creator rights the
  test must not have, pass `ownerId: null`. A spec about restricted surveys creates its survey through
  `/api/v3/surveys` with the owner's session, as `survey-visibility.spec.ts` does. `user.login()` only signs in: it opens no page, so the test goes
  straight to its own page and reads ids from the fixture (`user.workspaceId`), never from the URL. Pass
  `{ openApp: true }` only when where the app lands the user is the subject. That page is then the first
  one the browser loads, with a cold bundle cache, so a first click that opens a dialog or menu goes
  through `clickUntilVisible` (`utils/click-until.ts`): a click that lands before hydration is dropped.
  Host pages and links build
  on the `baseURL` fixture and listen on port 0, never a fixed port or `localhost:3000`, so the suite runs
  with `PLAYWRIGHT_BASE_URL` pointed elsewhere. A licence-gated page goes through
  `requireLicensedFeature`, which fails in CI rather than skipping.
- Unit tests: cover stable, high-value logic in `.ts` files, such as validators, transformers,
  evaluators, calculations, and edge cases. Keep assertions on inputs and outputs, colocate specs with
  the code they exercise (`utility.test.ts`), and mock at module boundaries with `vi.mock`, reusing a
  shared `__mocks__` module where one exists (`apps/web/lib/__mocks__/database.ts`) rather than
  redefining it inline.
- A unit test that runs an injected `<script>` under jsdom follows
  `apps/web/modules/ui/components/survey/load-surveys-script.test.ts`: the script runs on jsdom's own
  window, not the test's `window`, and its errors fail the run unless the test listens for them.
- For API v3 changes, check that the spec, generated schemas, and route refinements agree. Review
  contract coverage against real fixtures using `docs/api-v3-reference/contract-tests/README.md`;
  generation and adoption procedures live in
  `docs/development/technical-handbook/api-v3-schema-generation.mdx`.
- Manual QA, especially for releases: verify on staging and file bugs. If a bug is critical, backport and
  re-test. For UI detail below the journey level, manual verification plus a screenshot in the PR is the
  expected answer, not a new spec.
- Run `pnpm test` before opening a PR and `pnpm test:coverage` when touching critical flows.
- Merging, narrowing, or deleting an E2E spec is legitimate work — record it in the PR's Coverage table
  like any other change, and name in each row the test that still covers the behaviour, or "none".
  A test that is the only way another test can go red stays, as a `test.step` in a test that survives: the
  positive control for an assertion helper, or the allowed half of an allowed/denied pair whose denied half
  asserts an absence.
- Moving a test down a level starts from the old test's assertions, not its title. List every one,
  including the second half of a title ("counts X, and still warns Y") and what the browser was really
  observing: a disabled submit button is the form's own schema, not the server's. Each gets a named
  replacement, or a "none" row with the reason. A replacement that already existed is opened and read
  before it is named, and the move deletes what only the old test used: its seeds, helpers, exported
  constants and optional parameters. A spec left holding tests its name no longer describes is renamed
  after them.

Do not:

- Do not write component or UI unit tests for `.tsx` files. Mechanically, a unit test is a `*.test.ts`:
  `formbricks/no-tsx-unit-test` fails a `*.test.tsx` / `*.spec.tsx` (or `.jsx`), and a component test
  written in `.ts` is still a review finding. **This is not an instruction to write an E2E test instead**:
  the absence of a component unit test creates no coverage obligation. If a component holds logic worth
  proving, lift that logic into a `.ts` module and unit-test it there; the rendering is exercised
  incidentally by the feature journeys that already cross it. When the lift serves a bug fix, make it a
  commit of its own that keeps the behaviour unchanged, and fix in the next commit: `unit (red on main)`
  then means red on the lift commit, and the Coverage row names it. The one exception is the rendered
  survey in `packages/surveys`, whose attribute and structure contracts are tested as described above; the
  lint rule allows a test there that renders through `__fixtures__/rendered-survey`.
- Do not E2E a component. A language selector, a breadcrumb, a sidebar's link list, an ARIA attribute on
  one widget, a keystroke inside one editor, a field's validation message, a search box filtering a list —
  none of these justify a browser, a login, and a seeded tenant.
- Do not build a variant matrix. Cover the one case that carries the risk; a second viewport, theme,
  locale, role, or layout needs its own stated reason, and "the adjacent spec does it" is not one.
  Accessibility work on the rendered survey extends the existing axe gate
  (`survey-accessibility.spec.ts`), or the `packages/surveys` component tests when it is an attribute
  contract; elsewhere it becomes an assertion in that feature area's own spec. Either way, not a
  per-ticket a11y spec.
- Do not add coverage-driven or low-signal tests.
- Do not write tests that lock implementation details, markup, snapshots, or create churn — an assertion on
  an exact list of nav labels is churn, not coverage. Two outputs are their markup and may be asserted:
  the rendered survey's DOM contract (above), and an email's inline styles, since no stylesheet reaches a
  mail client.
- Do not create mega or flaky E2E tests; avoid timing hacks (`waitForTimeout`, `slowMo`) and unstable
  dependencies. `@slow` is triage metadata only: nothing in `playwright.config.ts` or CI reads it, so
  tagging a spec does not make its cost go away.
- Do not fix a flaky test by hiding it; fix its cause. A race a user could hit gets a product fix and the
  test stays as it is. A race in the test's own setup waits on a real signal: a response, a URL, an
  element's state, or `expect(...).toPass()` around an action that is safe to repeat. A timing assertion
  counts the work or uses a fake clock instead of measuring wall time, unless wall time is itself the
  property under test (a timing side channel). Such a test is tagged `@timing`, so it runs after the
  parallel suite in the `chromium-timing` project, and asserts on the medians of many interleaved
  samples, never on one measurement: the `@timing` test in `security.spec.ts` is the model. That project
  runs one worker, so `@timing` tests never overlap. Hiding means a sleep, a longer timeout or looser
  threshold, more `retries` (in `playwright.config.ts` or `test.describe.configure`), or quarantine
  (`test.skip`, `test.fixme`).

## Survey Bundles

- Code in `packages/surveys`, `packages/js-core`, `packages/sdk-core`, `packages/web-shell` and `packages/survey-ui` runs inside
  customer pages, so it assumes a hostile host: no global CSS (`*`, `:root`, `@property`), `type="button"` on
  every button that does not submit the survey, nothing that needs `eval` under a strict CSP, and no reliance
  on host globals (`define`, CSS custom properties such as `--spacing`).
- `packages/surveys` ships without zod. A helper or constant the renderer needs lives in a zod-free module of
  `@formbricks/types` (`error-codes.ts`, `overlay-appearance.ts`, `surveys/expression-tree.ts`), which the
  schema module re-exports; its build fails when a value import brings zod back.
- A strict `style-src` reports every element the browser parses with a `style` attribute, even one discarded
  afterwards, and every `<style>` without the host's nonce. Survey text is rich-text HTML full of `style`
  attributes, so markup is never parsed or injected raw: pass it through `stripInlineStyles` or
  `sanitizeSurveyHtml` from `@formbricks/survey-ui`, and write CSS with `textContent`. The `csp-safe`
  lint rules in those packages flag `DOMParser`, `innerHTML`, `dangerouslySetInnerHTML`,
  `setAttribute("style")` and `createElement("style")`; an exception is disabled on its line with the reason.
  Lint cannot see data, so `apps/web/playwright/survey-csp.spec.ts` renders the built bundle under the
  customer policy with styled text in every rich-text field. A new question type goes into the kitchen sink
  (`playwright/utils/kitchen-sink.ts`) and is covered by both suites; a new rich-text field goes into
  `withStyledText` in the spec.

## Storybook

- Stories live in `stories.tsx` in the component folder and import from `"./index"`.
- Use `@storybook/react-vite` and organize argTypes into `Behavior`, `Appearance`, `Content`.
- Include Default, Disabled (if supported), WithIcon (if supported), all variants, and edge cases.

## Documentation (Mintlify MDX)

The following conventions apply to published `.mdx` pages. Internal Markdown references such as
`docs/agents/*.md` use a document title (H1) and section headings (H2).

- Add frontmatter with `title`, `description`, and `icon` at the top of the MDX file.
- Do not start with an H1; use Camel Case headings (only capitalize the feature name).
- Use Mintlify components for steps and callouts.
- If Enterprise-only, add the Enterprise note block described in docs.

## GitHub Actions

- Set minimal `permissions` for `GITHUB_TOKEN`: read-only at the top of the workflow, write scopes on the
  jobs that use them. A called workflow declares its map as well, since OpenSSF Scorecard scores the
  repository 0 for one that inherits its caller's. A called job cannot ask for more than its caller grants,
  so jobs that need different scopes per caller (ECR `id-token`, GHCR `packages`) go in separate workflows
  that share composite actions, rather than every caller granting the union.
- For runners selected by expressions or labels outside `ubuntu-*`, review the resolved runner choices
  and ensure GitHub-hosted Ubuntu jobs harden the runner before other steps.
- Each `release/*` branch keeps its own copy of `.github/`. A workflow or shared-action change on `main`
  (runner, toolchain version, pinned action) doesn't reach a maintained release line unless it is
  backported. In the PR, say whether each maintained line needs it. Otherwise the gap shows up only when a
  security backport needs that check, as when `ubuntu-latest` moved to 26.04 and 6.1's
  `Validate Docker Build` failed in setup, because `main`'s runner pin (#9715) never reached that branch.
